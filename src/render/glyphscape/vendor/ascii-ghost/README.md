# ascii-ghost

`scene.js`、`wraith.js`、`util.js` 取自 [Ethan2258/ascii-ghost](https://github.com/Ethan2258/ascii-ghost)
的提交 `1d3217dac590bd0e02ee48d3f29aee6ef0e9133f`。`wraith.js`、`util.js` 原样未改；
`scene.js` 有下面几处本主题的改动，许可证见同目录的 `LICENSE`（MIT）。

`scene.d.ts` 是本主题为它写的类型声明，不属于上游。用法在 `src/lib/realm.ts`：
本主题传 `leftTree: false`（不画左边那棵小枯树，免得它长在左对齐的读数上）、`fps: 30`，
以及在手机（粗指针或窄于 640px）上取 1 的 `maxDpr`。

`scene.js` 的本主题改动：

- 标签页隐藏或系统开启减少动态效果时取消动画帧，不再模拟或绘制；恢复后从原处继续。
- 减少动态效果时直接显示已有鬼魂的静帧，不播放淡入。
- 启动和暂停期间的尺寸变化保留一帧静态场景。
- 新选项 `paused` 与实例方法 `setPaused()`：供页头的暂停/继续按钮停止和恢复模拟，不改变场景状态。

以前 `fps` 和 `maxDpr` 是本主题打在 `scene.js` 上的补丁，现在是上游的正式选项（同样的代码和默认值）。
升级时把上游 `src/` 里的三个文件覆盖过来、改掉上面的提交号，再重新打上上述补丁。
