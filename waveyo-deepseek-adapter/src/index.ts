import { Context, Schema, Service } from 'koishi'

export const name = 'waveyo-deepseek-adapter'

export const inject = { optional: ['http'] }

const DEEPSEEK_DEFAULTS = {
  baseUrl: 'https://api.deepseek.com/v1',
  chatPath: '/chat/completions',
  embeddingsPath: '/embeddings',
  timeoutMs: 30000,
  defaultModel: 'deepseek-chat',
}

export interface Config {
  endpoint: {
    baseUrl: string
    chatPath: string
    embeddingsPath: string
  }
  auth: {
    apiKey: string
    header: string
    prefix: string
  }
  model: {
    defaultModel: string
    available: string[]
  }
  request: {
    timeoutMs: number
  }
  headers: Record<string, string>
}

export const Config: Schema<Config> = Schema.object({
  endpoint: Schema.object({
    baseUrl: Schema.string().description('API 基础地址').default(DEEPSEEK_DEFAULTS.baseUrl),
    chatPath: Schema.string().description('对话接口路径').default(DEEPSEEK_DEFAULTS.chatPath),
    embeddingsPath: Schema.string().description('向量接口路径').default(DEEPSEEK_DEFAULTS.embeddingsPath),
  }),
  auth: Schema.object({
    apiKey: Schema.string().role('secret').description('API Key').default(''),
    header: Schema.string().description('鉴权 Header 名称').default('Authorization'),
    prefix: Schema.string().description('鉴权前缀').default('Bearer'),
  }),
  model: Schema.object({
    defaultModel: Schema.string().description('默认模型名称').default(DEEPSEEK_DEFAULTS.defaultModel),
    available: Schema.array(Schema.string()).description('可用模型列表').default([]),
  }),
  request: Schema.object({
    timeoutMs: Schema.number().description('请求超时毫秒').min(1000).default(DEEPSEEK_DEFAULTS.timeoutMs),
  }),
  headers: Schema.dict(Schema.string()).description('额外请求头').default({}),
})

export interface AdapterInferInput {
  text: string
  model?: string
  temperature?: number
  maxTokens?: number
  traceId?: string
}

export interface AdapterInferOutput {
  text: string
  model: string
  traceId?: string
  raw?: unknown
}

export interface AdapterEmbeddingInput {
  text: string
  model?: string
}

export interface AdapterEmbeddingOutput {
  vector: number[]
  model: string
  raw?: unknown
}

export class DeepSeekAdapterService extends Service {
  declare config: Config

  constructor(ctx: Context, config: Config) {
    super(ctx, 'deepseekAdapter', true)
    this.config = config
  }

  models() {
    const list = new Set<string>(this.config.model.available)
    if (this.config.model.defaultModel) list.add(this.config.model.defaultModel)
    return Array.from(list)
  }

  async infer(input: AdapterInferInput): Promise<AdapterInferOutput> {
    const model = input.model || this.config.model.defaultModel
    const body = {
      model,
      messages: [{ role: 'user', content: input.text }],
      temperature: input.temperature,
      max_tokens: input.maxTokens,
    }
    const { data, error } = await this.postJson(this.config.endpoint.chatPath, body)
    if (error || !data) {
      return { text: '', model, traceId: input.traceId, raw: error ?? data }
    }
    const message = data?.choices?.[0]?.message?.content
    const text = typeof message === 'string' ? message : ''
    return { text, model, traceId: input.traceId, raw: data }
  }

  async embeddings(input: AdapterEmbeddingInput): Promise<AdapterEmbeddingOutput> {
    const model = input.model || this.config.model.defaultModel
    const body = { model, input: input.text }
    const { data, error } = await this.postJson(this.config.endpoint.embeddingsPath, body)
    if (error || !data) {
      return { vector: [], model, raw: error ?? data }
    }
    const vector = Array.isArray(data?.data?.[0]?.embedding) ? data.data[0].embedding : []
    return { vector, model, raw: data }
  }

  private async postJson(path: string, body: unknown) {
    const http = (this.ctx as any).http
    if (!http) return { data: null, error: 'HTTP 服务不可用' }
    const url = this.joinUrl(this.config.endpoint.baseUrl, this.formatPath(path, this.config.model.defaultModel))
    try {
      const data = await http.post(url, body, {
        headers: this.buildHeaders(),
        responseType: 'json',
        timeout: this.config.request.timeoutMs,
      })
      return { data, error: null }
    } catch (error) {
      return { data: null, error }
    }
  }

  private buildHeaders() {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...this.config.headers,
    }
    const apiKey = this.config.auth.apiKey?.trim()
    if (apiKey) {
      const prefix = this.config.auth.prefix?.trim()
      headers[this.config.auth.header] = prefix ? `${prefix} ${apiKey}` : apiKey
    }
    return headers
  }

  private formatPath(path: string, model: string) {
    if (!path) return ''
    if (!path.includes('{model}')) return path
    return path.replace('{model}', encodeURIComponent(model))
  }

  private joinUrl(baseUrl: string, path: string) {
    const base = baseUrl.replace(/\/+$/, '')
    const next = path.replace(/^\/+/, '')
    return `${base}/${next}`
  }
}

declare module 'koishi' {
  interface Context {
    deepseekAdapter: DeepSeekAdapterService
  }
}

export function apply(ctx: Context, config: Config) {
  ctx.plugin(DeepSeekAdapterService, config)
}
