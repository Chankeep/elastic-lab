import { MathUtils, Plane, Raycaster, Vector2, Vector3 } from 'three';
import type { Box3, BufferGeometry, Camera, Mesh, Object3D } from 'three';
import type { SoftBody } from '../physics/SoftBody';

export interface InteractionTarget {
  meshes: Mesh<BufferGeometry>[];
  body: SoftBody;
  root: Object3D;
  bounds: Box3;
  mousePressDepth: number;
}

interface InteractionOptions {
  canvas: HTMLCanvasElement;
  camera: Camera;
  getTarget: () => InteractionTarget | null;
  onOrbit?: (yawDelta: number, pitchDelta: number) => void;
  onReset: () => void;
  onActivity?: () => void;
  onRelease?: (body: SoftBody) => void;
}

interface GrabPointer {
  id: number;
  target: InteractionTarget;
  plane: Plane;
  start: Vector2;
  current: Vector2;
  motionReference: Vector2;
  center: Vector2;
  startedAt: number;
  unitsPerPixel: number;
  radius: number;
  pointerType: string;
  pressure: number;
}

interface OrbitPointer {
  id: number;
  x: number;
  y: number;
}

export class InteractionController {
  private readonly options: InteractionOptions;
  private readonly window: Window;
  private readonly grabs = new Map<number, GrabPointer>();
  private readonly raycaster = new Raycaster();
  private readonly ndc = new Vector2();
  private readonly planePoint = new Vector3();
  private readonly cameraDirection = new Vector3();
  private readonly projectedCenter = new Vector3();
  private readonly extents = new Vector3();
  private readonly localTarget = new Vector3();
  private orbit: OrbitPointer | null = null;
  private pinchStart = 0;
  private lastGrabMotion = -Infinity;

  constructor(options: InteractionOptions) {
    this.options = options;
    this.window = options.canvas.ownerDocument.defaultView ?? window;

    options.canvas.addEventListener('pointerdown', this.onPointerDown);
    options.canvas.addEventListener('pointerleave', this.onPointerLeave);
    options.canvas.addEventListener('lostpointercapture', this.onCaptureLost);
    options.canvas.addEventListener('contextmenu', this.onContextMenu);
    options.canvas.addEventListener('dblclick', this.onDoubleClick);
    this.window.addEventListener('pointermove', this.onPointerMove);
    this.window.addEventListener('pointerup', this.onPointerUp);
    this.window.addEventListener('pointercancel', this.onPointerCancel);
    this.window.addEventListener('blur', this.onBlur);
    this.syncCursor();
  }

  update(now = performance.now()): void {
    if (this.grabs.size === 0) return;
    this.updateGrabs(now);
  }

  grabMotionAge(now: number): number | null {
    if (this.grabs.size === 0) return null;
    return Math.max(0, now - this.lastGrabMotion);
  }

  cancelAll(): void {
    const activeIds = [...this.grabs.keys()];
    if (this.orbit) activeIds.push(this.orbit.id);
    for (const id of activeIds) this.finishPointer(id, false);
  }

  dispose(): void {
    const { canvas } = this.options;
    this.cancelAll();
    delete canvas.dataset.interaction;
    canvas.removeEventListener('pointerdown', this.onPointerDown);
    canvas.removeEventListener('pointerleave', this.onPointerLeave);
    canvas.removeEventListener('lostpointercapture', this.onCaptureLost);
    canvas.removeEventListener('contextmenu', this.onContextMenu);
    canvas.removeEventListener('dblclick', this.onDoubleClick);
    this.window.removeEventListener('pointermove', this.onPointerMove);
    this.window.removeEventListener('pointerup', this.onPointerUp);
    this.window.removeEventListener('pointercancel', this.onPointerCancel);
    this.window.removeEventListener('blur', this.onBlur);
  }

  private readonly onPointerDown = (event: PointerEvent): void => {
    if (this.orbit || this.grabs.size >= 2 || this.grabs.has(event.pointerId)) return;
    if (event.button !== 0 && (event.pointerType !== 'mouse' || event.button !== 2)) return;

    if (event.button === 0 && this.startGrab(event)) {
      event.preventDefault();
      this.capture(event.pointerId);
      this.syncCursor();
      this.options.onActivity?.();
      return;
    }

    if (event.pointerType !== 'mouse' || this.grabs.size > 0 || !this.options.onOrbit) return;
    this.orbit = { id: event.pointerId, x: event.clientX, y: event.clientY };
    this.capture(event.pointerId);
    event.preventDefault();
    this.syncCursor();
  };

  private readonly onPointerMove = (event: PointerEvent): void => {
    const grab = this.grabs.get(event.pointerId);
    if (grab) {
      const now = performance.now();
      grab.current.set(event.clientX, event.clientY);
      const penPressureChanged = grab.pointerType === 'pen' && Math.abs(event.pressure - grab.pressure) >= 0.04;
      // Do not let cursor tremor or simulated soft-body motion sustain the audio.
      if (grab.motionReference.distanceToSquared(grab.current) >= 9 || penPressureChanged) {
        grab.motionReference.copy(grab.current);
        this.lastGrabMotion = now;
      }
      grab.pressure = event.pressure;
      this.updateGrabs(now);
      event.preventDefault();
      return;
    }

    const orbit = this.orbit;
    if (!orbit || orbit.id !== event.pointerId) return;
    const yawDelta = (event.clientX - orbit.x) * 0.006;
    const pitchDelta = (event.clientY - orbit.y) * 0.006;
    orbit.x = event.clientX;
    orbit.y = event.clientY;
    this.options.onOrbit?.(yawDelta, pitchDelta);
    event.preventDefault();
  };

  private readonly onPointerUp = (event: PointerEvent): void => {
    if (this.finishPointer(event.pointerId, true)) event.preventDefault();
  };

  private readonly onPointerCancel = (event: PointerEvent): void => {
    this.finishPointer(event.pointerId, false);
  };

  private readonly onPointerLeave = (event: PointerEvent): void => {
    if (!this.options.canvas.hasPointerCapture(event.pointerId)) {
      this.finishPointer(event.pointerId, false);
    }
  };

  private readonly onCaptureLost = (event: PointerEvent): void => {
    this.finishPointer(event.pointerId, false);
  };

  private readonly onContextMenu = (event: MouseEvent): void => event.preventDefault();

  private readonly onDoubleClick = (event: MouseEvent): void => {
    event.preventDefault();
    this.cancelAll();
    this.options.onReset();
  };

  private readonly onBlur = (): void => this.cancelAll();

  private startGrab(event: PointerEvent): boolean {
    const { camera, canvas, getTarget } = this.options;
    const target = getTarget();
    const rect = canvas.getBoundingClientRect();
    if (!target || rect.width <= 0 || rect.height <= 0) return false;

    camera.updateWorldMatrix(true, false);
    target.root.updateWorldMatrix(true, true);
    this.setRay(event.clientX, event.clientY, rect);

    const hit = this.raycaster.intersectObjects(target.meshes, false)[0];
    if (!hit) return false;

    const { bounds, root } = target;
    bounds.getCenter(this.projectedCenter).applyMatrix4(root.matrixWorld).project(camera);
    bounds.getSize(this.extents);
    const radius = Math.max(this.extents.x, this.extents.y, this.extents.z)
      * root.matrixWorld.getMaxScaleOnAxis() * 0.5;
    const center = new Vector2(
      rect.left + (this.projectedCenter.x + 1) * rect.width * 0.5,
      rect.top + (1 - this.projectedCenter.y) * rect.height * 0.5,
    );
    const start = new Vector2(event.clientX, event.clientY);
    const plane = new Plane().setFromNormalAndCoplanarPoint(
      camera.getWorldDirection(this.cameraDirection), hit.point,
    );
    this.setRay(event.clientX + 1, event.clientY, rect);
    const projectedPixel = this.raycaster.ray.intersectPlane(plane, this.planePoint);
    const unitsPerPixel = projectedPixel ? projectedPixel.distanceTo(hit.point) : 0;

    target.root.worldToLocal(this.localTarget.copy(hit.point));
    target.body.grab(event.pointerId, this.localTarget, hit.face ?? undefined);
    this.grabs.set(event.pointerId, {
      id: event.pointerId,
      target,
      plane,
      start,
      current: start.clone(),
      motionReference: start.clone(),
      center,
      startedAt: performance.now(),
      unitsPerPixel,
      radius,
      pointerType: event.pointerType,
      pressure: event.pressure,
    });
    this.pinchStart = this.pinchDistance();
    return true;
  }

  private updateGrabs(now: number): void {
    const { canvas, camera } = this.options;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    camera.updateWorldMatrix(true, false);
    const pinchIn = Math.max(0, this.pinchStart - this.pinchDistance());
    for (const grab of this.grabs.values()) {
      this.setRay(grab.current.x, grab.current.y, rect);
      const { ray } = this.raycaster;
      if (!ray.intersectPlane(grab.plane, this.planePoint)) continue;

      const travel = grab.start.distanceTo(grab.current);
      const inward = Math.max(0, grab.start.distanceTo(grab.center) - grab.current.distanceTo(grab.center));
      const holdProgress = MathUtils.smoothstep(now - grab.startedAt, 55, 235);
      const holdAttenuation = 1 - MathUtils.smoothstep(travel, 8, 54);
      let depth = grab.unitsPerPixel * (inward * 0.30 + pinchIn * 0.17);
      let holdDepth = 0;
      if (grab.pointerType === 'touch') holdDepth = 0.16;
      if (grab.pointerType === 'mouse') holdDepth = grab.target.mousePressDepth;
      depth += grab.radius * holdDepth * holdProgress * holdAttenuation;
      if (grab.pointerType === 'pen') depth += grab.radius * 0.29 * grab.pressure * holdProgress;
      depth = Math.min(grab.radius * 0.34, depth);

      // Project depth through the current camera ray to keep the pick beneath the pointer.
      this.planePoint.addScaledVector(ray.direction, depth);
      grab.target.root.worldToLocal(this.localTarget.copy(this.planePoint));
      grab.target.body.moveGrab(grab.id, this.localTarget);
    }
  }

  private pinchDistance(): number {
    if (this.grabs.size !== 2) return 0;
    const pointers = this.grabs.values();
    const first = pointers.next().value;
    const second = pointers.next().value;
    return first && second ? first.current.distanceTo(second.current) : 0;
  }

  private setRay(x: number, y: number, rect: DOMRect): void {
    this.ndc.set(
      (x - rect.left) / rect.width * 2 - 1,
      1 - (y - rect.top) / rect.height * 2,
    );
    this.raycaster.setFromCamera(this.ndc, this.options.camera);
  }

  private capture(id: number): void {
    try {
      this.options.canvas.setPointerCapture(id);
    } catch {
      // Window listeners also cover synthesized events that have no native pointer to capture.
    }
  }

  private finishPointer(id: number, playRelease: boolean): boolean {
    const grab = this.grabs.get(id);
    if (!grab && this.orbit?.id !== id) return false;

    if (grab) {
      this.grabs.delete(id);
      if (this.grabs.size === 0) this.lastGrabMotion = -Infinity;
      this.pinchStart = 0;
      grab.target.body.release(id);
      if (playRelease) this.options.onRelease?.(grab.target.body);
    } else {
      this.orbit = null;
    }

    const { canvas } = this.options;
    if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
    this.syncCursor();
    return true;
  }

  private syncCursor(): void {
    this.options.canvas.dataset.interaction = this.grabs.size > 0 ? 'grab' : this.orbit ? 'orbit' : 'idle';
  }
}
