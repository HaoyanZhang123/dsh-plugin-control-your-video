// Test data only. The user-facing contract is in docs/三文档契约.md.
export function documentFixture(durations = [1, 2], { audio = '无声', orientation = '横屏' } = {}) {
  const total = Number(durations.reduce((a, b) => a + b, 0).toFixed(6));
  const sound = audio === '有声' ? '节拍提示' : '';
  return {
    brief: [
      '# 创意文档', '用户需求：演示变化', '创作目标：看懂图形的变化', '目标受众：初次观看者',
      '核心创意：让色块替代文字演示', '风格：简洁', '保留项：', '禁止项：',
      `画幅：${orientation}`, `音轨：${audio}`, '成功标准：变化前后清晰可辨',
    ].join('\n'),
    plan: [
      '# 制作方案', `总时长：${total} 秒`, `总镜数：${durations.length}`, `画幅：${orientation}`, `音轨：${audio}`,
      '结构：由小变大', '技术路线：本地代码绘制', '视觉设计：深色背景上的亮色块', `声音设计：${sound}`,
      '素材与资源：程序绘制', '风险：边缘闪烁', '小样验证：放大运动边缘检查锯齿',
      '费用与外发：无', '交付标准：完整可播放的 MP4',
    ].join('\n'),
    storyboard: [
      '# 分镜脚本', '|镜号|时长|画面|目的|动源|声音|做法|素材|验证|', '|---|---|---|---|---|---|---|---|---|',
      ...durations.map((duration, i) => `|${i + 1}|${duration}秒|圆形逐步扩大|呈现变化|元素动效|${sound}|本地代码绘制||检查边缘|`),
    ].join('\n'),
  };
}
