import { Context, Schema, Service } from 'koishi'

/**
 *
 * @description 插件名称标识
 */
export const name = 'waveyo-brain'

/**
 *
 * @description 可选依赖服务声明
 */
export const inject = {
  optional: [
    'persona',
    'guard',
    'renderer',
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
 * @description Brain 默认配置
 */
const BRAIN_DEFAULTS = {
  primaryAdapter: 'openai',
  primaryModel: 'gpt-4o-mini',
  secondaryAdapter: 'openai-like',
  secondaryModel: '',
  secondaryStrategy: 'round-robin' as RotationStrategy,
  timeoutMs: 30000,
  rateLimitPerUser: 30,
  rateLimitPerGuild: 60,
  rateLimitWindowMs: 60000,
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
    timeoutMs: number
  }
  routing: {
    weights: Record<string, number>
  }
  tools: {
    allow: string[]
  }
  rateLimit: {
    perUser: number
    perGuild: number
    windowMs: number
  }
}

/**
 *
 * @description Brain 配置 Schema
 */
export const Config: Schema<Config> = Schema.object({
  model: Schema.object({
    primaryAdapter: Schema.dynamic(ADAPTER_DYNAMIC_KEY).description('主 adapter 标识').default(BRAIN_DEFAULTS.primaryAdapter),
    primaryModel: Schema.string().description('主 adapter 模型').default(BRAIN_DEFAULTS.primaryModel),
    secondaryAdapter: Schema.dynamic(ADAPTER_DYNAMIC_KEY).description('备 adapter 标识').default(BRAIN_DEFAULTS.secondaryAdapter),
    secondaryModel: Schema.string().description('备 adapter 模型').default(BRAIN_DEFAULTS.secondaryModel),
    secondaryModels: Schema.array(Schema.string()).description('备 adapter 候选模型列表').default([]),
    secondaryStrategy: Schema.union([
      Schema.const('fixed').description('固定'),
      Schema.const('round-robin').description('轮询'),
      Schema.const('random').description('随机'),
    ]).description('备 adapter 轮换策略').default(BRAIN_DEFAULTS.secondaryStrategy),
    candidates: Schema.array(Schema.string()).description('候选模型列表').default([]),
    timeoutMs: Schema.number().description('推理超时毫秒').min(1000).default(BRAIN_DEFAULTS.timeoutMs),
  }),
  routing: Schema.object({
    weights: Schema.dict(Schema.number().description('模型权重').min(0)).description('模型权重映射').default({}),
  }),
  tools: Schema.object({
    allow: Schema.array(Schema.string()).description('允许启用的工具名称').default([]),
  }),
  rateLimit: Schema.object({
    perUser: Schema.number().description('单用户窗口内最大请求数').min(0).default(BRAIN_DEFAULTS.rateLimitPerUser),
    perGuild: Schema.number().description('单群组窗口内最大请求数').min(0).default(BRAIN_DEFAULTS.rateLimitPerGuild),
    windowMs: Schema.number().description('限流统计窗口毫秒').min(1000).default(BRAIN_DEFAULTS.rateLimitWindowMs),
  }),
})

export interface BrainInferInput {
  text: string
  userId?: string
  guildId?: string
  channelId?: string
  traceId?: string
  context?: string[]
}

export interface BrainInferOutput {
  text: string
  traceId: string
  decision?: GuardReviewOutput['decision']
  risk?: GuardReviewOutput['risk']
}

interface PersonaComposeInput {
  text: string
  userId?: string
  guildId?: string
  traceId?: string
}

interface PersonaComposeOutput {
  text: string
  traceId?: string
}

interface GuardReviewInput {
  text: string
  userId?: string
  guildId?: string
  traceId?: string
}

interface GuardReviewOutput {
  text?: string
  decision: 'approve' | 'revise' | 'refuse'
  risk: 'low' | 'medium' | 'high'
}

interface RendererSegmentInput {
  text: string
  traceId?: string
}

interface RendererSegmentOutput {
  text?: string
  segments?: string[]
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

type PersonaService = {
  compose: (input: PersonaComposeInput) => Promise<PersonaComposeOutput> | PersonaComposeOutput
}

type GuardService = {
  review: (input: GuardReviewInput) => Promise<GuardReviewOutput> | GuardReviewOutput
}

type RendererService = {
  segment: (input: RendererSegmentInput) => Promise<RendererSegmentOutput> | RendererSegmentOutput
}

type AdapterService = {
  infer: (input: AdapterInferInput) => Promise<AdapterInferOutput> | AdapterInferOutput
  models?: () => string[]
}

export class BrainService extends Service {
  declare config: Config
  secondaryIndex = 0

  /**
   *
   * @description 构建 Brain 服务
   * @param ctx Koishi 上下文
   * @param config 插件配置
   */
  constructor(ctx: Context, config: Config) {
    super(ctx, 'brain', true)
    this.config = config
  }

  /**
   *
   * @description 健康检查
   * @returns 健康状态与时间戳
   */
  health() {
    return { ok: true, ts: Date.now() }
  }

  /**
   *
   * @description 获取可用模型清单
   * @returns 模型名称列表
   */
  models() {
    const list = new Set<string>(Object.keys(this.config.routing.weights))
    if (this.config.model.primaryModel) {
      list.add(this.config.model.primaryModel)
    }
    if (this.config.model.secondaryModel) {
      list.add(this.config.model.secondaryModel)
    }
    for (const model of this.config.model.secondaryModels) {
      list.add(model)
    }
    for (const model of this.config.model.candidates) {
      list.add(model)
    }
    return Array.from(list)
  }

  /**
   *
   * @description 获取允许的工具列表
   * @returns 工具名称列表
   */
  tools() {
    return this.config.tools.allow
  }

  /**
   *
   * @description 主推理入口，串联 Persona、Guard、Renderer
   * @param input 推理输入
   * @returns 推理输出
   */
  async infer(input: BrainInferInput): Promise<BrainInferOutput> {
    const traceId = input.traceId ?? this.makeTraceId()
    let text = this.normalizeText(input.text)
    if (!text) {
      return { text: '', traceId }
    }

    const personaService = (this.ctx as Context & { persona?: PersonaService }).persona
    if (personaService) {
      const personaResult = await personaService.compose({
        text,
        userId: input.userId,
        guildId: input.guildId,
        traceId,
      })
      if (personaResult?.text) {
        text = personaResult.text
      }
    }

    const primaryAdapter = this.resolveAdapter(this.config.model.primaryAdapter)
    const secondaryAdapter = this.resolveAdapter(this.config.model.secondaryAdapter)
    const primaryModel = this.normalizeText(this.config.model.primaryModel)
    let adapterResult: AdapterInferOutput | undefined
    if (primaryAdapter) {
      adapterResult = await primaryAdapter.infer({
        text,
        model: primaryModel || undefined,
        traceId,
      })
    }
    if ((!adapterResult?.text || !primaryAdapter) && secondaryAdapter) {
      const secondaryModel = this.selectSecondaryModel(primaryModel)
      adapterResult = await secondaryAdapter.infer({
        text,
        model: secondaryModel || primaryModel || undefined,
        traceId,
      })
    }
    if (adapterResult?.text) {
      text = adapterResult.text
    }

    const guardService = (this.ctx as Context & { guard?: GuardService }).guard
    let decision: GuardReviewOutput['decision'] | undefined
    let risk: GuardReviewOutput['risk'] | undefined
    if (guardService) {
      const guardResult = await guardService.review({
        text,
        userId: input.userId,
        guildId: input.guildId,
        traceId,
      })
      decision = guardResult.decision
      risk = guardResult.risk
      if (guardResult.text) {
        text = guardResult.text
      }
      if (guardResult.decision === 'refuse') {
        return { text, traceId, decision, risk }
      }
    }

    const rendererService = (this.ctx as Context & { renderer?: RendererService }).renderer
    if (rendererService) {
      const renderResult = await rendererService.segment({ text, traceId })
      if (renderResult?.text) {
        text = renderResult.text
      }
    }

    return { text, traceId, decision, risk }
  }

  private resolveAdapter(provider: string): AdapterService | undefined {
    const key = this.normalizeText(provider).toLowerCase()
    const ctx = this.ctx as Context & {
      openaiAdapter?: AdapterService
      openaiLikeAdapter?: AdapterService
      deepseekAdapter?: AdapterService
      googleGeminiAdapter?: AdapterService
      qwenAdapter?: AdapterService
    }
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
   * @description 规范化文本输入
   * @param value 原始文本
   * @returns 处理后的文本
   */
  private normalizeText(value?: string) {
    if (!value) return ''
    return String(value).trim()
  }

  /**
   *
   * @description 生成追踪标识
   * @returns traceId
   */
  private makeTraceId() {
    return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`
  }
}

declare module 'koishi' {
  interface Context {
    brain: BrainService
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
  ctx.plugin(BrainService, config)
}
