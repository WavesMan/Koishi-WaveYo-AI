import { Context, Schema, Service } from 'koishi'

/**
 *
 * @description 插件名称标识
 */
export const name = 'waveyo-memory'

/**
 *
 * @description Memory 默认配置
 */
const MEMORY_DEFAULTS = {
  ttlMs: 600000,
  maxItems: 10000,
}

export type MemoryLayer = 'Global' | 'Preset' | 'Guild' | 'User'

export interface Config {
  layers: {
    global: boolean
    preset: boolean
    guild: boolean
    user: boolean
  }
  engine: {
    vector: string
  }
  cache: {
    ttlMs: number
    maxItems: number
  }
}

/**
 *
 * @description Memory 配置 Schema
 */
export const Config: Schema<Config> = Schema.object({
  layers: Schema.object({
    global: Schema.boolean().description('启用全局记忆层').default(true),
    preset: Schema.boolean().description('启用预设记忆层').default(true),
    guild: Schema.boolean().description('启用群组记忆层').default(true),
    user: Schema.boolean().description('启用用户记忆层').default(true),
  }),
  engine: Schema.object({
    vector: Schema.string().description('向量检索引擎标识').default('memory'),
  }),
  cache: Schema.object({
    ttlMs: Schema.number().description('缓存有效期毫秒').min(1000).default(MEMORY_DEFAULTS.ttlMs),
    maxItems: Schema.number().description('单层最大记忆条数').min(1).default(MEMORY_DEFAULTS.maxItems),
  }),
})

export interface MemoryItem {
  id: string
  text: string
  layer: MemoryLayer
  scopeId?: string
  createdAt: number
  vector?: number[]
}

export interface MemoryMessagesInput {
  layer: MemoryLayer
  scopeId?: string
  limit?: number
}

export interface MemorySearchInput {
  query: string
  layers?: MemoryLayer[]
  limit?: number
}

export interface MemoryTimelineInput {
  scopeId?: string
  limit?: number
}

export interface MemoryEmbeddingInput {
  text: string
}

export class MemoryService extends Service {
  declare config: Config
  store: Record<MemoryLayer, MemoryItem[]>

  /**
   *
   * @description 构建 Memory 服务
   * @param ctx Koishi 上下文
   * @param config 插件配置
   */
  constructor(ctx: Context, config: Config) {
    super(ctx, 'memory', true)
    this.config = config
    this.store = {
      Global: [],
      Preset: [],
      Guild: [],
      User: [],
    }
  }

  /**
   *
   * @description 按层级读取记忆片段
   * @param input 查询条件
   * @returns 记忆列表
   */
  messages(input: MemoryMessagesInput): MemoryItem[] {
    const list = this.store[input.layer].filter((item) => {
      if (!input.scopeId) return true
      return item.scopeId === input.scopeId
    })
    const limit = this.normalizeLimit(input.limit, 50)
    return list.slice(Math.max(0, list.length - limit))
  }

  /**
   *
   * @description 生成向量嵌入
   * @param input 输入文本
   * @returns 向量数组
   */
  embeddings(input: MemoryEmbeddingInput): number[] {
    const text = this.normalizeText(input.text)
    if (!text) return []
    return this.embedText(text)
  }

  /**
   *
   * @description 关键词检索记忆片段
   * @param input 检索条件
   * @returns 记忆列表
   */
  search(input: MemorySearchInput): MemoryItem[] {
    const layers = input.layers ?? this.layers()
    const query = this.normalizeText(input.query)
    const result: MemoryItem[] = []
    for (const layer of layers) {
      for (const item of this.store[layer]) {
        if (query && !item.text.includes(query)) continue
        result.push(item)
      }
    }
    const limit = this.normalizeLimit(input.limit, 20)
    return result.slice(0, limit)
  }

  /**
   *
   * @description 生成时间轴视图
   * @param input 查询条件
   * @returns 时间轴列表
   */
  timeline(input: MemoryTimelineInput): MemoryItem[] {
    const list: MemoryItem[] = []
    for (const layer of Object.keys(this.store) as MemoryLayer[]) {
      for (const item of this.store[layer]) {
        if (input.scopeId && item.scopeId !== input.scopeId) continue
        list.push(item)
      }
    }
    list.sort((a, b) => a.createdAt - b.createdAt)
    const limit = this.normalizeLimit(input.limit, 50)
    return list.slice(Math.max(0, list.length - limit))
  }

  /**
   *
   * @description 获取启用的层级
   * @returns 层级列表
   */
  layers(): MemoryLayer[] {
    const result: MemoryLayer[] = []
    if (this.config.layers.global) result.push('Global')
    if (this.config.layers.preset) result.push('Preset')
    if (this.config.layers.guild) result.push('Guild')
    if (this.config.layers.user) result.push('User')
    return result
  }

  /**
   *
   * @description 写入记忆片段
   * @param item 记忆对象
   * @returns 规范化后的记忆对象
   */
  append(item: Omit<MemoryItem, 'id' | 'createdAt'> & { id?: string; createdAt?: number }) {
    const text = this.normalizeText(item.text)
    if (!text) {
      return {
        id: item.id ?? this.makeId(),
        text: '',
        layer: item.layer,
        scopeId: item.scopeId,
        createdAt: item.createdAt ?? Date.now(),
        vector: item.vector,
      }
    }
    const stored: MemoryItem = {
      id: item.id ?? this.makeId(),
      text,
      layer: item.layer,
      scopeId: item.scopeId,
      createdAt: item.createdAt ?? Date.now(),
      vector: item.vector,
    }
    this.store[item.layer].push(stored)
    this.trimOverflow(item.layer)
    return stored
  }

  /**
   *
   * @description 限制缓存长度
   * @param layer 记忆层级
   */
  private trimOverflow(layer: MemoryLayer) {
    const list = this.store[layer]
    if (list.length <= this.config.cache.maxItems) return
    const removeCount = list.length - this.config.cache.maxItems
    list.splice(0, removeCount)
  }

  /**
   *
   * @description 生成向量嵌入
   * @param text 文本
   * @returns 向量数组
   */
  private embedText(text: string): number[] {
    const bucket = Array.from({ length: 8 }, () => 0)
    for (let i = 0; i < text.length; i += 1) {
      bucket[i % bucket.length] += text.charCodeAt(i)
    }
    const max = Math.max(...bucket, 1)
    return bucket.map((value) => Number((value / max).toFixed(4)))
  }

  /**
   *
   * @description 生成记忆标识
   * @returns id
   */
  private makeId() {
    return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`
  }

  /**
   *
   * @description 规范化文本
   * @param value 原始文本
   * @returns 处理后的文本
   */
  private normalizeText(value?: string) {
    if (!value) return ''
    return String(value).trim()
  }

  /**
   *
   * @description 规范化数量限制
   * @param value 输入值
   * @param fallback 默认值
   * @returns 规范化后的限制值
   */
  private normalizeLimit(value: number | undefined, fallback: number) {
    if (!value || Number.isNaN(value) || value <= 0) return fallback
    return Math.floor(value)
  }
}

declare module 'koishi' {
  interface Context {
    memory: MemoryService
  }
}

/**
 *
 * @description 插件入口
 * @param ctx Koishi 上下文
 * @param config 插件配置
 */
export function apply(ctx: Context, config: Config) {
  ctx.plugin(MemoryService, config)
}
