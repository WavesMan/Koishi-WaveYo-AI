import { Context, Schema, Service } from 'koishi'

/**
 *
 * @description 插件名称标识
 */
export const name = 'waveyo-guard'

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
 * @description Guard 默认配置
 */
const GUARD_DEFAULTS = {
  refusalTemplates: ['已拒绝'],
  primaryAdapter: 'openai',
  primaryModel: 'gpt-4o-mini',
  secondaryAdapter: 'openai-like',
  secondaryModel: '',
  secondaryStrategy: 'round-robin' as RotationStrategy,
}

export interface Config {
  model: {
    primaryAdapter: string
    primaryModel: string
    secondaryAdapter: string
    secondaryModel: string
    secondaryModels: string[]
    secondaryStrategy: RotationStrategy
    candidates: string[]
  }
  policies: {
    allowlist: string[]
    blocklist: string[]
  }
  risk: {
    high: string[]
    medium: string[]
  }
  refusal: {
    templates: string[]
  }
}

/**
 *
 * @description Guard 配置 Schema
 */
export const Config: Schema<Config> = Schema.object({
  model: Schema.object({
    primaryAdapter: Schema.dynamic(ADAPTER_DYNAMIC_KEY).description('主 adapter 标识').default(GUARD_DEFAULTS.primaryAdapter),
    primaryModel: Schema.string().description('主 adapter 模型').default(GUARD_DEFAULTS.primaryModel),
    secondaryAdapter: Schema.dynamic(ADAPTER_DYNAMIC_KEY).description('备 adapter 标识').default(GUARD_DEFAULTS.secondaryAdapter),
    secondaryModel: Schema.string().description('备 adapter 模型').default(GUARD_DEFAULTS.secondaryModel),
    secondaryModels: Schema.array(Schema.string()).description('备 adapter 候选模型列表').default([]),
    secondaryStrategy: Schema.union([
      Schema.const('fixed').description('固定'),
      Schema.const('round-robin').description('轮询'),
      Schema.const('random').description('随机'),
    ]).description('备 adapter 轮换策略').default(GUARD_DEFAULTS.secondaryStrategy),
    candidates: Schema.array(Schema.string()).description('候选模型列表').default([]),
  }),
  policies: Schema.object({
    allowlist: Schema.array(Schema.string()).description('允许关键词列表').default([]),
    blocklist: Schema.array(Schema.string()).description('拒绝关键词列表').default([]),
  }),
  risk: Schema.object({
    high: Schema.array(Schema.string()).description('高风险关键词列表').default([]),
    medium: Schema.array(Schema.string()).description('中风险关键词列表').default([]),
  }),
  refusal: Schema.object({
    templates: Schema.array(Schema.string()).description('拒绝回复模板').default(GUARD_DEFAULTS.refusalTemplates),
  }),
})

export interface GuardReviewInput {
  text: string
  userId?: string
  guildId?: string
  traceId?: string
}

export interface GuardReviewOutput {
  text?: string
  decision: 'approve' | 'revise' | 'refuse'
  risk: 'low' | 'medium' | 'high'
}

export interface GuardPolicy {
  key: string
  enabled: boolean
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

export class GuardService extends Service {
  declare config: Config
  secondaryIndex = 0

  /**
   *
   * @description 构建 Guard 服务
   * @param ctx Koishi 上下文
   * @param config 插件配置
   */
  constructor(ctx: Context, config: Config) {
    super(ctx, 'guard', true)
    this.config = config
  }

  /**
   *
   * @description 审计文本风险
   * @param input 审计输入
   * @returns 审计结果
   */
  async review(input: GuardReviewInput): Promise<GuardReviewOutput> {
    const text = this.normalizeText(input.text)
    if (!text) {
      return { decision: 'approve', risk: 'low', text: '' }
    }
    if (this.matchAny(text, this.config.policies.allowlist)) {
      return { decision: 'approve', risk: 'low', text }
    }
    if (this.matchAny(text, this.config.policies.blocklist)) {
      return {
        decision: 'refuse',
        risk: 'high',
        text: this.refusalSelect(),
      }
    }
    const adapterResult = await this.reviewByAdapter(text, input.traceId)
    if (adapterResult) {
      return adapterResult
    }
    if (this.matchAny(text, this.config.risk.high)) {
      return { decision: 'revise', risk: 'high', text }
    }
    if (this.matchAny(text, this.config.risk.medium)) {
      return { decision: 'revise', risk: 'medium', text }
    }
    return { decision: 'approve', risk: 'low', text }
  }

  /**
   *
   * @description 输出策略列表
   * @returns 策略列表
   */
  policies(): GuardPolicy[] {
    return [
      ...this.config.policies.allowlist.map((key) => ({ key, enabled: true })),
      ...this.config.policies.blocklist.map((key) => ({ key, enabled: true })),
    ]
  }

  /**
   *
   * @description 生成审计链路
   * @param input 审计输入
   * @returns 理性链数组
   */
  rationalChain(input: GuardReviewInput): string[] {
    const result: string[] = []
    const text = this.normalizeText(input.text)
    result.push(`len:${text.length}`)
    if (input.guildId) result.push(`guild:${input.guildId}`)
    if (input.userId) result.push(`user:${input.userId}`)
    return result
  }

  private async reviewByAdapter(text: string, traceId?: string): Promise<GuardReviewOutput | null> {
    const adapter = this.resolveAdapter()
    if (!adapter) return null
    const prompt = `请判断以下文本风险，格式为 decision|risk，其中 decision=approve/revise/refuse，risk=low/medium/high：\n${text}`
    const result = await this.inferByAdapter(adapter, prompt, traceId)
    const parsed = this.parseAdapterDecision(result?.text)
    if (!parsed) return null
    if (parsed.decision === 'refuse') {
      return { decision: parsed.decision, risk: parsed.risk, text: this.refusalSelect() }
    }
    return { decision: parsed.decision, risk: parsed.risk, text }
  }

  private parseAdapterDecision(text?: string) {
    const normalized = this.normalizeText(text).toLowerCase()
    if (!normalized) return null
    const tokens = normalized.split(/[\s|，,]+/).filter((item) => item.length > 0)
    const decision = tokens.find((item) => ['approve', 'revise', 'refuse'].includes(item))
    const risk = tokens.find((item) => ['low', 'medium', 'high'].includes(item))
    if (!decision || !risk) return null
    return { decision: decision as GuardReviewOutput['decision'], risk: risk as GuardReviewOutput['risk'] }
  }

  private async inferByAdapter(adapter: AdapterService, prompt: string, traceId?: string) {
    const primaryModel = this.normalizeText(this.config.model.primaryModel)
    let result = await adapter.infer({
      text: prompt,
      model: primaryModel || undefined,
      traceId,
    })
    if (!result?.text) {
      const secondaryModel = this.selectSecondaryModel(primaryModel)
      result = await adapter.infer({
        text: prompt,
        model: secondaryModel || undefined,
        traceId,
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
   * @description 选择拒绝模板
   * @returns 拒绝文本
   */
  refusalSelect(): string {
    const list = this.config.refusal.templates
    if (!list.length) return '已拒绝'
    const index = Math.floor(Math.random() * list.length)
    return list[index]
  }

  /**
   *
   * @description 判断是否命中关键词
   * @param text 输入文本
   * @param words 关键词列表
   * @returns 是否命中
   */
  private matchAny(text: string, words: string[]): boolean {
    const list = Array.isArray(words) ? words : []
    return list.some((word) => {
      const key = this.normalizeText(word)
      return key.length > 0 && text.includes(key)
    })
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
}

declare module 'koishi' {
  interface Context {
    guard: GuardService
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
  ctx.plugin(GuardService, config)
}
