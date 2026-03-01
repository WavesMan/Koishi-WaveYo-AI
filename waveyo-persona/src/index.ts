import { Context, Schema, Service } from 'koishi'

/**
 *
 * @description 插件名称标识
 */
export const name = 'waveyo-persona'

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
 * @description Persona 默认配置
 */
const PERSONA_DEFAULTS = {
  templateVersion: 'v1',
  cacheTtlMs: 300000,
  primaryAdapter: 'openai',
  primaryModel: 'gpt-4o-mini',
  secondaryAdapter: 'openai-like',
  secondaryModel: '',
  secondaryStrategy: 'round-robin' as RotationStrategy,
}

export interface Config {
  templateVersion: string
  model: {
    primaryAdapter: string
    primaryModel: string
    secondaryAdapter: string
    secondaryModel: string
    secondaryModels: string[]
    secondaryStrategy: RotationStrategy
    candidates: string[]
  }
  style: {
    prefix: string
    suffix: string
  }
  cache: {
    ttlMs: number
  }
}

/**
 *
 * @description Persona 配置 Schema
 */
export const Config: Schema<Config> = Schema.object({
  templateVersion: Schema.string().description('模板版本标识').default(PERSONA_DEFAULTS.templateVersion),
  model: Schema.object({
    primaryAdapter: Schema.dynamic(ADAPTER_DYNAMIC_KEY).description('主 adapter 标识').default(PERSONA_DEFAULTS.primaryAdapter),
    primaryModel: Schema.string().description('主 adapter 模型').default(PERSONA_DEFAULTS.primaryModel),
    secondaryAdapter: Schema.dynamic(ADAPTER_DYNAMIC_KEY).description('备 adapter 标识').default(PERSONA_DEFAULTS.secondaryAdapter),
    secondaryModel: Schema.string().description('备 adapter 模型').default(PERSONA_DEFAULTS.secondaryModel),
    secondaryModels: Schema.array(Schema.string()).description('备 adapter 候选模型列表').default([]),
    secondaryStrategy: Schema.union([
      Schema.const('fixed').description('固定'),
      Schema.const('round-robin').description('轮询'),
      Schema.const('random').description('随机'),
    ]).description('备 adapter 轮换策略').default(PERSONA_DEFAULTS.secondaryStrategy),
    candidates: Schema.array(Schema.string()).description('候选模型列表').default([]),
  }),
  style: Schema.object({
    prefix: Schema.string().description('回复前缀').default(''),
    suffix: Schema.string().description('回复后缀').default(''),
  }),
  cache: Schema.object({
    ttlMs: Schema.number().description('缓存有效期毫秒').min(1000).default(PERSONA_DEFAULTS.cacheTtlMs),
  }),
})

export interface PersonaComposeInput {
  text: string
  userId?: string
  guildId?: string
  traceId?: string
}

export interface PersonaComposeOutput {
  text: string
  traceId?: string
}

export interface PersonaGroupProfile {
  guildId: string
  tags: Record<string, number>
}

export interface PersonaPolicy {
  key: string
  value: string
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

export class PersonaService extends Service {
  declare config: Config
  groupProfiles: Map<string, PersonaGroupProfile>
  policiesMap: Map<string, PersonaPolicy>
  secondaryIndex = 0

  /**
   *
   * @description 构建 Persona 服务
   * @param ctx Koishi 上下文
   * @param config 插件配置
   */
  constructor(ctx: Context, config: Config) {
    super(ctx, 'persona', true)
    this.config = config
    this.groupProfiles = new Map()
    this.policiesMap = new Map()
  }

  /**
   *
   * @description 合成风格文本
   * @param input 输入文本
   * @returns 合成结果
   */
  async compose(input: PersonaComposeInput): Promise<PersonaComposeOutput> {
    const base = this.normalizeText(input.text)
    if (!base) {
      return { text: '', traceId: input.traceId }
    }
    const rewritten = await this.composeByAdapter(base, input.traceId)
    const draft = rewritten || base
    const prefix = this.normalizeText(this.config.style.prefix)
    const suffix = this.normalizeText(this.config.style.suffix)
    const text = `${prefix}${draft}${suffix}`
    return { text, traceId: input.traceId }
  }

  /**
   *
   * @description 获取群画像集合
   * @returns 群画像列表
   */
  groups(): PersonaGroupProfile[] {
    return Array.from(this.groupProfiles.values())
  }

  /**
   *
   * @description 获取策略列表
   * @returns 策略列表
   */
  policies(): PersonaPolicy[] {
    return Array.from(this.policiesMap.values())
  }

  /**
   *
   * @description 写入群画像
   * @param profile 群画像对象
   * @returns 处理后的群画像
   */
  upsertGroup(profile: PersonaGroupProfile) {
    const guildId = this.normalizeText(profile.guildId)
    if (!guildId) {
      return profile
    }
    const stored = { ...profile, guildId }
    this.groupProfiles.set(guildId, stored)
    return stored
  }

  /**
   *
   * @description 写入策略
   * @param policy 策略对象
   * @returns 处理后的策略
   */
  upsertPolicy(policy: PersonaPolicy) {
    const key = this.normalizeText(policy.key)
    if (!key) {
      return policy
    }
    const stored = { ...policy, key }
    this.policiesMap.set(key, stored)
    return stored
  }

  private async composeByAdapter(text: string, traceId?: string) {
    const adapter = this.resolveAdapter()
    if (!adapter) return ''
    const prompt = `请保持原意并根据风格需求润色以下内容：\n${text}`
    const result = await this.inferByAdapter(adapter, prompt, traceId)
    return this.normalizeText(result?.text)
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
    persona: PersonaService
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
  ctx.plugin(PersonaService, config)
}
