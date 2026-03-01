# koishi-plugin-waveyo-persona

[![npm](https://img.shields.io/npm/v/koishi-plugin-waveyo-persona?style=flat-square)](https://www.npmjs.com/package/koishi-plugin-waveyo-persona)

动态人格与拟人风格引擎，按群与关系因子合成一致的人格表现

## 文档导航
- 总体方案：../WaveYo-AI-DEV%20Docs/WaveYo-Plugins-Plan.md
- 分步开发计划：../WaveYo-AI-DEV%20Docs/WaveYo-Dev-Plan.md
- Brain：../waveyo-brain/readme.md
- Memory：../waveyo-memory/readme.md
- Guard：../waveyo-guard/readme.md

## 总体说明
Persona 将基础人格、群级增量设定与关系因子叠加，生成一致的 System Prompt，并在末端施加风格化标识策略，使对话风格在不同群组保持可控差异。

## 统一接口范式
- 版本：/api/v1
- 鉴权：Bearer JWT，按 persona:read、persona:write 授权
- 统一响应：成功返回 data、meta、traceId，失败返回 error.code、error.message、error.details、traceId
- 幂等：写入类接口支持 Idempotency-Key
- 时间：毫秒时间戳，UTC

## 本插件接口
- GET /api/v1/persona/compose：人格合成
  - 请求字段：guildId、userId
  - 响应字段：base、groupDelta、relationshipFactor、composed、styleHints
- PATCH /api/v1/persona/groups/{guildId}：群级人格调整
  - 请求字段：delta、style
  - 响应字段：guildId、delta、style
- GET /api/v1/persona/policies：风格与标识策略
  - 响应字段：suffixes、probability、regexRules

## 关键交互
- 接入 Memory：读取群设定与用户关系因子
- 服务 Brain：提供合成后的 System Prompt
- 与 Guard 联动：拒绝语气风格保持一致

## 数据与存储
- persona_groups：群级增量配置与风格策略
- relationships：关系因子与好感度
- persona_templates：基础人格模板与版本

## 架构图（ASCII）
Memory 画像
  ↓
Persona 合成
  ↓
Brain 组装上下文

## 潜在瓶颈与扩展
- 频繁合成开销：缓存与阈值触发更新
- 风格漂移：模板版本化与回滚能力
