import { Context, Schema, Service } from 'koishi'

/**
 *
 * @description 插件名称标识
 */
export const name = 'waveyo-learner'

export const inject = {
  optional: [
    'openaiAdapter',
    'openaiLikeAdapter',
    'deepseekAdapter',
    'googleGeminiAdapter',
    'qwenAdapter',
  ],
}

const ADAPTER_DYNAMIC_KEY = 'waveyo.adapter.choices'

const ADAPTER_IDS = ['openai', 'openai-like', 'deepseek', 'google-gemini', 'qwen']

type RotationStrategy = 'fixed' | 'round-robin' | 'random'

/**
 *
 * @description Learner 默认配置
 */
const LEARNER_DEFAULTS = {
  batchWindowMs: 60000,
  batchSize: 200,
  primaryAdapter: 'openai',
  primaryModel: 'gpt-4o-mini',
  secondaryAdapter: 'openai-like',
  secondaryModel: '',
  secondaryStrategy: 'round-robin' as RotationStrategy,
  minCount: 5,
  maxTags: 20,
}

export interface Config {
  batch: {
    windowMs: number
    size: number
  }
  model: {
    primaryAdapter: string
    primaryModel: string
    secondaryAdapter: string
    secondaryModel: string
    secondaryModels: string[]
    secondaryStrategy: RotationStrategy
    candidates: string[]
  }
  limits: {
    minCount: number
    maxTags: number
  }
}

/**
 *
 * @description Learner 配置 Schema
 */
export const Config: Schema<Config> = Schema.object({
  batch: Schema.object({
    windowMs: Schema.number().description('批处理窗口毫秒').min(1000).default(LEARNER_DEFAULTS.batchWindowMs),
    size: Schema.number().description('单批最大条数').min(1).default(LEARNER_DEFAULTS.batchSize),
  }),
  model: Schema.object({
    primaryAdapter: Schema.dynamic(ADAPTER_DYNAMIC_KEY).description('主 adapter 标识').default(LEARNER_DEFAULTS.primaryAdapter),
    primaryModel: Schema.string().description('主 adapter 模型').default(LEARNER_DEFAULTS.primaryModel),
    secondaryAdapter: Schema.dynamic(ADAPTER_DYNAMIC_KEY).description('备 adapter 标识').default(LEARNER_DEFAULTS.secondaryAdapter),
    secondaryModel: Schema.string().description('备 adapter 模型').default(LEARNER_DEFAULTS.secondaryModel),
    secondaryModels: Schema.array(Schema.string()).description('备 adapter 候选模型列表').default([]),
    secondaryStrategy: Schema.union([
      Schema.const('fixed').description('固定'),
      Schema.const('round-robin').description('轮询'),
      Schema.const('random').description('随机'),
    ]).description('备 adapter 轮换策略').default(LEARNER_DEFAULTS.secondaryStrategy),
    candidates: Schema.array(Schema.string()).description('候选模型列表').default([]),
  }),
  limits: Schema.object({
    minCount: Schema.number().description('最小统计样本数').min(1).default(LEARNER_DEFAULTS.minCount),
    maxTags: Schema.number().description('最大标签数量').min(1).default(LEARNER_DEFAULTS.maxTags),
  }),
})

export interface LearnerItem {
  text: string
  userId?: string
  guildId?: string
  channelId?: string
}

export interface LearnerBatchResult {
  accepted: number
}

export interface LearnerSummaryResult {
  summary: string
}

export interface LearnerTagsResult {
  tags: string[]
}

export interface LearnerPersonaUpdate {
  key: string
  weight: number
}

export interface LearnerPersonaUpdatesResult {
  tags: LearnerPersonaUpdate[]
}

interface AdapterInferInput {
  text: string
  model?: string
  traceId?: string
}

interface AdapterInferOutput {
  text: string
  model: string
  traceId?: string
  raw?: unknown
}

type AdapterService = {
  infer: (input: AdapterInferInput) => Promise<AdapterInferOutput> | AdapterInferOutput
}

export class LearnerService extends Service {
  declare config: Config
  buffer: LearnerItem[]
  secondaryIndex = 0

  /**
   *
   * @description 构建 Learner 服务
   * @param ctx Koishi 上下文
   * @param config 插件配置
   */
  constructor(ctx: Context, config: Config) {
    super(ctx, 'learner', true)
    this.config = config
    this.buffer = []
  }

  /**
   *
   * @description 写入批处理数据
   * @param items 语料集合
   * @returns 接收条数
   */
  ingestBatch(items: LearnerItem[]): LearnerBatchResult {
    const normalized = Array.isArray(items)
      ? items
          .map((item) => ({
            ...item,
            text: this.normalizeText(item.text),
          }))
          .filter((item) => item.text.length > 0)
      : []
    const capped = normalized.slice(0, this.config.batch.size)
    this.buffer.push(...capped)
    if (this.buffer.length > this.config.batch.size) {
      this.buffer.splice(0, this.buffer.length - this.config.batch.size)
    }
    return { accepted: capped.length }
  }

  /**
   *
   * @description 生成摘要
   * @param items 语料集合
   * @returns 摘要结果
   */
  async summarize(items: string[]): Promise<LearnerSummaryResult> {
    const trimmed = this.normalizeList(items)
    const summary = (await this.summarizeByAdapter(trimmed)) || trimmed.slice(0, 5).join('。')
    return { summary }
  }

  /**
   *
   * @description 生成梗词列表
   * @param items 语料集合
   * @returns 标签结果
   */
  async memes(items: string[]): Promise<LearnerTagsResult> {
    const normalized = this.normalizeList(items)
    const tagsFromAdapter = await this.tagsByAdapter(normalized)
    const tags = (tagsFromAdapter.length ? tagsFromAdapter : this.extractTags(normalized)).slice(0, this.config.limits.maxTags)
    return { tags }
  }

  /**
   *
   * @description 生成画像更新结果
   * @param items 语料集合
   * @returns 更新结果
   */
  async personaUpdates(items: string[]): Promise<LearnerPersonaUpdatesResult> {
    const normalized = this.normalizeList(items)
    const tagsFromAdapter = await this.tagsByAdapter(normalized)
    const tags = (tagsFromAdapter.length ? tagsFromAdapter : this.extractTags(normalized)).slice(0, this.config.limits.maxTags)
    const result = tags.map((tag, index) => ({
      key: tag,
      weight: Number((1 - index * 0.05).toFixed(2)),
    }))
    return { tags: result }
  }

  /**
   *
   * @description 提取关键词
   * @param items 语料集合
   * @returns 标签数组
   */
  private extractTags(items: string[]): string[] {
    const map = new Map<string, number>()
    for (const item of items) {
      for (const word of item.split(/[\s，。！？,.!?]+/)) {
        const key = word.trim()
        if (!key) continue
        map.set(key, (map.get(key) ?? 0) + 1)
      }
    }
    const sorted = Array.from(map.entries()).sort((a, b) => b[1] - a[1])
    if (sorted.length < this.config.limits.minCount) {
      return sorted.map(([key]) => key)
    }
    return sorted.map(([key]) => key)
  }

  private async summarizeByAdapter(items: string[]) {
    if (!items.length) return ''
    const adapter = this.resolveAdapter()
    if (!adapter) return ''
    const prompt = `请基于以下内容生成简洁摘要：\n${items.join('\n')}`
    const result = await this.inferByAdapter(adapter, prompt)
    return this.normalizeText(result?.text)
  }

  private async tagsByAdapter(items: string[]) {
    if (!items.length) return []
    const adapter = this.resolveAdapter()
    if (!adapter) return []
    const prompt = `请从以下内容提取关键词，使用中文逗号分隔：\n${items.join('\n')}`
    const result = await this.inferByAdapter(adapter, prompt)
    const text = this.normalizeText(result?.text)
    return text
      .split(/[,，]/)
      .map((item) => this.normalizeText(item))
      .filter((item) => item.length > 0)
  }

  private async inferByAdapter(adapter: AdapterService, prompt: string) {
    const primaryModel = this.normalizeText(this.config.model.primaryModel)
    let result = await adapter.infer({
      text: prompt,
      model: primaryModel || undefined,
    })
    if (!result?.text) {
      const secondaryModel = this.selectSecondaryModel(primaryModel)
      result = await adapter.infer({
        text: prompt,
        model: secondaryModel || undefined,
      })
    }
    return result
  }

  private resolveAdapter(): AdapterService | undefined {
    const primaryKey = this.normalizeText(this.config.model.primaryAdapter).toLowerCase()
    const secondaryKey = this.normalizeText(this.config.model.secondaryAdapter).toLowerCase()
    const ctx = this.ctx as Context & {
      openaiAdapter?: AdapterService
      openaiLikeAdapter?: AdapterService
      deepseekAdapter?: AdapterService
      googleGeminiAdapter?: AdapterService
      qwenAdapter?: AdapterService
    }
    const primary = this.pickAdapter(primaryKey, ctx)
    if (primary) return primary
    return this.pickAdapter(secondaryKey, ctx)
  }

  private pickAdapter(
    key: string,
    ctx: {
      openaiAdapter?: AdapterService
      openaiLikeAdapter?: AdapterService
      deepseekAdapter?: AdapterService
      googleGeminiAdapter?: AdapterService
      qwenAdapter?: AdapterService
    }
  ) {
    if (key === 'openai') return ctx.openaiAdapter
    if (key === 'openai-like') return ctx.openaiLikeAdapter
    if (key === 'deepseek') return ctx.deepseekAdapter
    if (key === 'gemini' || key === 'google-gemini') return ctx.googleGeminiAdapter
    if (key === 'qwen') return ctx.qwenAdapter
    return ctx.openaiAdapter
  }

  private selectSecondaryModel(primaryModel: string) {
    const candidates = this.buildSecondaryModels()
    if (!candidates.length) return primaryModel
    const strategy = this.normalizeText(this.config.model.secondaryStrategy).toLowerCase()
    if (strategy === 'random') {
      return candidates[Math.floor(Math.random() * candidates.length)]
    }
    if (strategy === 'round-robin') {
      const index = this.secondaryIndex % candidates.length
      this.secondaryIndex = (this.secondaryIndex + 1) % candidates.length
      return candidates[index]
    }
    return candidates[0]
  }

  private buildSecondaryModels() {
    const list = new Set<string>()
    const secondaryModel = this.normalizeText(this.config.model.secondaryModel)
    if (secondaryModel) list.add(secondaryModel)
    for (const model of this.config.model.secondaryModels) {
      const normalized = this.normalizeText(model)
      if (normalized) list.add(normalized)
    }
    for (const model of this.config.model.candidates) {
      const normalized = this.normalizeText(model)
      if (normalized) list.add(normalized)
    }
    return Array.from(list)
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
   * @description 规范化列表
   * @param items 输入列表
   * @returns 处理后的列表
   */
  private normalizeList(items?: string[]) {
    if (!Array.isArray(items)) return []
    return items.map((item) => this.normalizeText(item)).filter((item) => item.length > 0)
  }
}

declare module 'koishi' {
  interface Context {
    learner: LearnerService
  }
}

/**
 *
 * @description 插件入口
 * @param ctx Koishi 上下文
 * @param config 插件配置
 */
export function apply(ctx: Context, config: Config) {
  ctx.on('ready', () => {
    const runtime = ctx as Context & {
      openaiAdapter?: unknown
      openaiLikeAdapter?: unknown
      deepseekAdapter?: unknown
      googleGeminiAdapter?: unknown
      qwenAdapter?: unknown
    }
    const choices: string[] = []
    if (runtime.openaiAdapter) choices.push('openai')
    if (runtime.openaiLikeAdapter) choices.push('openai-like')
    if (runtime.deepseekAdapter) choices.push('deepseek')
    if (runtime.googleGeminiAdapter) choices.push('google-gemini')
    if (runtime.qwenAdapter) choices.push('qwen')
    ctx.schema.set(ADAPTER_DYNAMIC_KEY, Schema.union(choices.length ? choices : ADAPTER_IDS))
  })
  ctx.plugin(LearnerService, config)
}
