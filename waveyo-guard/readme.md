# koishi-plugin-waveyo-guard

[![npm](https://img.shields.io/npm/v/koishi-plugin-waveyo-guard?style=flat-square)](https://www.npmjs.com/package/koishi-plugin-waveyo-guard)

理性审计与合规避险中枢，负责草稿审核、事实校验与拒绝策略

## 文档导航
- 总体方案：../WaveYo-AI-DEV%20Docs/WaveYo-Plugins-Plan.md
- 分步开发计划：../WaveYo-AI-DEV%20Docs/WaveYo-Dev-Plan.md
- Brain：../waveyo-brain/readme.md
- Memory：../waveyo-memory/readme.md
- Persona：../waveyo-persona/readme.md
- Renderer：../waveyo-renderer/readme.md

## 总体说明
Guard 接收 Brain 生成的草稿与话题上下文，完成敏感识别、事实核查与逻辑纠错，并输出风险等级、修订建议或拒绝策略。它是合规与可信度的最后防线。

## 统一接口范式
- 版本：/api/v1
- 鉴权：Bearer JWT，按 guard:review、guard:policy 等能力授权
- 统一响应：成功返回 data、meta、traceId，失败返回 error.code、error.message、error.details、traceId
- 幂等：写入类接口支持 Idempotency-Key
- 时间：毫秒时间戳，UTC

## 本插件接口
- GET /api/v1/guard/policies：审计策略与拒绝语库
  - 请求字段：scopeType、scopeId
  - 响应字段：sensitiveRules、refusalTemplates、updatedAt
- POST /api/v1/guard/review：草稿审计
  - 请求字段：draft、topicContext、guildId、userId
  - 响应字段：risk、reasons、decision、fixes
- POST /api/v1/guard/rational-chain：理性链验证
  - 请求字段：topic、facts
  - 响应字段：fact、logic、conclusion
- POST /api/v1/guard/refusal/select：拒绝策略选择
  - 请求字段：risk、personaStyle
  - 响应字段：text、styleTag

## 关键交互
- 接入 Brain：接收草稿并返回审计结果
- 读取 Memory：查询相关上下文或历史争议记录
- 受 Persona 影响：拒绝语气与风格与人格一致

## 数据与存储
- guard_policies：存储敏感策略、拒绝模板与作用域
- guard_reviews：审计记录与风险分布统计

## 架构图（ASCII）
Brain 草稿
  ↓
Guard（审计、纠错、拒绝策略）
  ↓
Brain 组装最终回复

## 潜在瓶颈与扩展
- 审计阻塞：并行审计与前置过滤
- 高敏话题：策略快速命中与拒绝语库优化
