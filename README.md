# ELASTIC LAB

ELASTIC LAB（捏一下再走）是一个全屏的 3D 解压玩具。橡胶小黄鸭、果冻、液态金属和硅胶都可以捏扁、拉长，松手后会以各自的方式回弹。实时 3D 交互需要 WebGL 2。

互动灵感来自 [Adult Swim 的 Elastic Man](https://www.adultswim.com/etcetera/elastic-man)。

## 本地启动

使用 Node.js 20.19 或更高的 20.x 版本，或者 22.12 及以上版本。

```powershell
git clone https://github.com/Chankeep/elastic-lab.git
cd elastic-lab
npm ci
npm run dev
```

开发预览地址为 [127.0.0.1:5174](http://127.0.0.1:5174/)。`npm run build` 执行 TypeScript 检查并生成 `dist/`。`npm run preview` 在 [127.0.0.1:4182](http://127.0.0.1:4182/) 提供生产构建预览。

- 鼠标拖动模型可拉伸，按住硅胶表面可压出凹陷。拖动背景或在画布内右键拖动可转动视角。
- 触屏上单指拖动可拉伸，短按可按压。两指抓住不同位置后可拉开或捏合。
- 双击、`R` 或右上角复位按钮会恢复形状和视角。`M` 或右上角扬声器按钮可切换音效。
- 右上角画质菜单默认使用 `Auto`，括号内显示当前档位。可选择 `High`、`Medium` 或 `Low` 锁定画质。所选模式会在当前浏览器保留。

## 构建小红书小工具

```sh
npm run build:minitool
```

上传包生成在 `.local/minitool/elastic-lab-xiaohongshu.zip`。ZIP 根目录是 `index.html`，包含经典脚本、样式和四张玩具缩略图。拟音随脚本打包，可离线解码。支持的小红书客户端使用容器接口保存画质，并为顶部胶囊按钮留出空间。WebGL 2 不可用时可以浏览静态玩具预览。 [小红书小工具开发文档](https://miniapp-sandbox.xiaohongshu.com/minitool/doc)

## 实现

| 模块 | 实现 |
| --- | --- |
| `src/physics/` | 低分辨率四面体格架，使用 120 Hz 固定步长、Verlet 积分和 XPBD 约束。求解距离、弯曲、局部体积和表面抓取，并对局部翻转设限。四个物体分别配置质量、刚度、表面张力、阻尼和恢复速度。 |
| `src/models/` | 隐式曲面生成原始造型和分级网格。高分辨率表面与眼睛绑定在同一物理格架上，随形变同步更新位置和法线。 |
| `src/render/` | 程序化 HDR 工作室光源经 PMREM 预滤波后用于 PBR 反射。果冻使用 Transmission、折射和 Fresnel 边缘着色。橡胶与硅胶使用固定在表面上的微纹理，硅胶用背光散射近似表现薄边透光。 |
| `src/input/`、`src/audio/` | 射线拾取连接表面三角形与物理格架，Pointer Events 管理独立触点及取消。Web Audio 连续播放各自的实录拟音，根据应变和运动速度调节音量、音高和滤波，并按释放能量触发回弹声。[录音来源](src/audio/assets/SOURCES.md) |
| `src/scene/`、`src/performance.ts`、`src/ui.ts` | 管理材质切换、相机、资源回收及安全区域。自动画质根据浏览器报告的 CPU 逻辑核心数和可用的内存提示选择起始档，再按帧时间调整 DPR、表面细分、迭代次数和折射分辨率。物体静止时停止重绘，页面隐藏时暂停模拟。 |

## 验证

```powershell
npm run test:physics
npx playwright install chromium
npm run test:e2e
```

也可设置 `$env:PLAYWRIGHT_CHANNEL='chrome'` 使用本机已安装的 Chrome。Playwright 会复用开发服务，或自行启动。截图和测试输出位于 `.local/playwright/`。

- 物理压力测试覆盖四种物体的快速拉扯和双向挤压，检查四面体有向体积、数值稳定性、释放回位和表面精度切换。
- 桌面浏览器覆盖四种物体切换、抓取、拉伸、回弹、视角和复位，并记录互动帧时间。
- Chromium 手机模拟通过 DevTools 协议派发触摸事件，覆盖触摸长按、双指拉伸与捏合、触摸取消，以及窄屏和横屏布局。真实手机的性能、触感和扬声器输出仍待验证。

四面体受到极端压缩时，求解器会限制受影响节点的位移，让同一次抓取还能继续移动或折返。局部体积约束能防止四面体翻转，极端折叠下较远的表面仍可能相交。

## 相关作品

- [城市飞鸟图鉴](https://github.com/Chankeep/city-bird-pack)

## 许可

项目代码和项目自行渲染的素材采用 MIT 许可。分发代码副本或实质部分时，请保留版权声明和许可全文。 [MIT License](LICENSE)

拟音取自 CC0 录音。Three.js 采用 MIT 许可。浏览器构建附带 `LICENSES.txt`，小工具脚本内嵌对应的版权和许可声明。 [拟音来源](src/audio/assets/SOURCES.md) · [Three.js 许可证](licenses/three-MIT.txt)
