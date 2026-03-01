# koishi-plugin-waveyo-renderer

[![npm](https://img.shields.io/npm/v/koishi-plugin-waveyo-renderer?style=flat-square)](https://www.npmjs.com/package/koishi-plugin-waveyo-renderer)

回复渲染与发送策略引擎，负责分切、节奏与平台适配

## 文档导航
- 总体方案：../WaveYo-AI-DEV%20Docs/WaveYo-Plugins-Plan.md
- 分步开发计划：../WaveYo-AI-DEV%20Docs/WaveYo-Dev-Plan.md
- Brain：../waveyo-brain/readme.md
- Persona：../waveyo-persona/readme.md
- Guard：../waveyo-guard/readme.md

## 总体说明
Renderer 将长回复切分为多段短句，结合延时策略与平台能力探测模拟真人打字节奏，保障不同协议下的稳定送达与一致体验。

## 统一接口范式
- 版本：/api/v1
- 鉴权：Bearer JWT，按 renderer:segment、renderer:schedule 授权
- 统一响应：成功返回 data、meta、traceId，失败返回 error.code、error.message、error.details、traceId
- 幂等：写入类接口支持 Idempotency-Key
- 时间：毫秒时间戳，UTC

## 本插件接口
- POST /api/v1/renderer/segment：分切与节奏策略
  - 请求字段：text、maxLen、breaks、styleHints
  - 响应字段：items、typing、delayPlan
- POST /api/v1/renderer/schedule：发送调度
  - 请求字段：items、channelId、adapter
  - 响应字段：scheduled、failed
- GET /api/v1/renderer/capabilities：平台能力探测
  - 请求字段：adapter
  - 响应字段：maxLen、typingSupport、rateLimit

## 关键交互
- 接入 Brain：接收最终草稿并分切
- 接入适配器：按平台能力控制消息节奏

## 数据与存储
- renderer_profiles：平台能力与限速配置
- renderer_logs：送达与失败日志

## 架构图（ASCII）
Brain 草稿
  ↓
Renderer 分切与节奏
  ↓
适配器发送

## 潜在瓶颈与扩展
- 平台限速：动态节奏与重试策略
- 超长回复：分段与摘要兜底
