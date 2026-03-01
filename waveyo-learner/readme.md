# koishi-plugin-waveyo-learner

[![npm](https://img.shields.io/npm/v/koishi-plugin-waveyo-learner?style=flat-square)](https://www.npmjs.com/package/koishi-plugin-waveyo-learner)

异步语义分析与梗知识库，负责画像更新与群话题提炼

## 文档导航
- 总体方案：../WaveYo-AI-DEV%20Docs/WaveYo-Plugins-Plan.md
- 分步开发计划：../WaveYo-AI-DEV%20Docs/WaveYo-Dev-Plan.md
- Brain：../waveyo-brain/readme.md
- Memory：../waveyo-memory/readme.md
- Persona：../waveyo-persona/readme.md

## 总体说明
Learner 以异步批处理方式聚合消息，提取关键词、梗词与情感趋势，更新用户画像与群画像。它不阻塞对话链路，主要通过定时任务与队列触发。

## 统一接口范式
- 版本：/api/v1
- 鉴权：Bearer JWT，按 learner:ingest、learner:read 授权
- 统一响应：成功返回 data、meta、traceId，失败返回 error.code、error.message、error.details、traceId
- 幂等：写入类接口支持 Idempotency-Key
- 时间：毫秒时间戳，UTC

## 本插件接口
- POST /api/v1/learner/ingest-batch：批量摄取消息
  - 请求字段：messages
  - 响应字段：accepted、rejected
- POST /api/v1/learner/summarize：群语料摘要
  - 请求字段：guildId、range
  - 响应字段：topics、sentiment、keyPhrases
- GET /api/v1/learner/memes：梗库查询
  - 请求字段：guildId、limit
  - 响应字段：word、definition、count、lastSeen
- GET /api/v1/learner/persona-updates：画像更新建议
  - 请求字段：userId、guildId
  - 响应字段：tags、score、updatedAt

## 关键交互
- 接入 Memory：读取历史语料与写入梗库结果
- 影响 Persona：画像标签影响人格合成
- 由 Brain 触发：在低峰期或定时任务进行批处理

## 数据与存储
- memes：梗词库与统计
- learner_jobs：批处理任务状态
- persona_tags：画像标签与权重

## 架构图（ASCII）
消息流
  ↓
Learner（异步分析、画像更新）
  ↓
Memory 与 Persona

## 潜在瓶颈与扩展
- 批量任务高峰：队列削峰与分片处理
- 画像漂移：阈值触发与定期重估
