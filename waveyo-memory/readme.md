# koishi-plugin-waveyo-memory

[![npm](https://img.shields.io/npm/v/koishi-plugin-waveyo-memory?style=flat-square)](https://www.npmjs.com/package/koishi-plugin-waveyo-memory)

长期记忆与检索中心，支持分层存储与向量检索

## 文档导航
- 总体方案：../WaveYo-AI-DEV%20Docs/WaveYo-Plugins-Plan.md
- 分步开发计划：../WaveYo-AI-DEV%20Docs/WaveYo-Dev-Plan.md
- Brain：../waveyo-brain/readme.md
- Learner：../waveyo-learner/readme.md
- Persona：../waveyo-persona/readme.md

## 总体说明
Memory 提供用户、群组、预设与全局分层记忆，结合关系型存储、向量数据库与时间轴缓存，支撑 RAG 检索与对话连贯性。

## 统一接口范式
- 版本：/api/v1
- 鉴权：Bearer JWT，按 memory:write、memory:read 授权
- 统一响应：成功返回 data、meta、traceId，失败返回 error.code、error.message、error.details、traceId
- 幂等：写入类接口支持 Idempotency-Key
- 分页：列表接口使用 limit 与 nextCursor
- 时间：毫秒时间戳，UTC

## 本插件接口
- POST /api/v1/memory/messages：写入消息与上下文
  - 请求字段：guildId、channelId、userId、content、ts、layer
  - 响应字段：id
- POST /api/v1/memory/embeddings：写入向量索引
  - 请求字段：messageId、vector、dimension、metadata
  - 响应字段：id
- POST /api/v1/memory/search：分层检索
  - 请求字段：query、layers、scope、topK
  - 响应字段：items、source、hitRate
- GET /api/v1/memory/timeline：时间轴上下文
  - 请求字段：scope、limit
  - 响应字段：items、nextCursor
- GET /api/v1/memory/layers：层级与引擎配置
  - 响应字段：layers、engines

## 关键交互
- 接入 Brain：提供 RAG 片段与热上下文
- 接入 Learner：写入梗库与画像依据
- 与 Persona/Guard 共享：读取画像与历史敏感记录

## 数据与存储
- 关系型：users、guilds、messages、relationships
- 向量库：embeddings（messageId、vector、guildId、userId、ts）
- 缓存：timeline 与检索结果缓存

## 架构图（ASCII）
消息 → Memory（关系型）
       ↓
     向量索引
       ↓
    分层检索
       ↓
      Brain

## 潜在瓶颈与扩展
- 向量检索延迟：分区索引与预过滤
- 记忆膨胀：层级命中阈值与过期策略
