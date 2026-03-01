import { Context, Schema, Service } from 'koishi'

export const name = 'waveyo-google-gemini-adapter'

export const inject = { optional: ['http'] }

const GEMINI_DEFAULTS = {
  baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
  chatPath: 'models/{model}:generateContent',
  embeddingsPath: 'models/{model}:embedContent',
  timeoutMs: 30000,
  defaultModel: 'gemini-1.5-flash',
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
    baseUrl: Schema.string().description('API 基础地址').default(GEMINI_DEFAULTS.baseUrl),
    chatPath: Schema.string().description('对话接口路径').default(GEMINI_DEFAULTS.chatPath),
    embeddingsPath: Schema.string().description('向量接口路径').default(GEMINI_DEFAULTS.embeddingsPath),
  }),
  auth: Schema.object({
    apiKey: Schema.string().role('secret').description('API Key').default(''),
    header: Schema.string().description('鉴权 Header 名称').default('x-goog-api-key'),
    prefix: Schema.string().description('鉴权前缀').default(''),
  }),
  model: Schema.object({
    defaultModel: Schema.string().description('默认模型名称').default(GEMINI_DEFAULTS.defaultModel),
    available: Schema.array(Schema.string()).description('可用模型列表').default([]),
  }),
  request: Schema.object({
    timeoutMs: Schema.number().description('请求超时毫秒').min(1000).default(GEMINI_DEFAULTS.timeoutMs),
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

export class GoogleGeminiAdapterService extends Service {
  declare config: Config

  constructor(ctx: Context, config: Config) {
    super(ctx, 'googleGeminiAdapter', true)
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
      contents: [{ role: 'user', parts: [{ text: input.text }] }],
      generationConfig: {
        temperature: input.temperature,
        maxOutputTokens: input.maxTokens,
      },
    }
    const { data, error } = await this.postJson(this.config.endpoint.chatPath, body, model)
    if (error || !data) {
      return { text: '', model, traceId: input.traceId, raw: error ?? data }
    }
    const parts = data?.candidates?.[0]?.content?.parts
    const text = Array.isArray(parts) ? parts.map((part: any) => part?.text).filter(Boolean).join('') : ''
    return { text, model, traceId: input.traceId, raw: data }
  }

  async embeddings(input: AdapterEmbeddingInput): Promise<AdapterEmbeddingOutput> {
    const model = input.model || this.config.model.defaultModel
    const body = { content: { parts: [{ text: input.text }] } }
    const { data, error } = await this.postJson(this.config.endpoint.embeddingsPath, body, model)
    if (error || !data) {
      return { vector: [], model, raw: error ?? data }
    }
    const vector = Array.isArray(data?.embedding?.values) ? data.embedding.values : []
    return { vector, model, raw: data }
  }

  private async postJson(path: string, body: unknown, model: string) {
    const http = (this.ctx as any).http
    if (!http) return { data: null, error: 'HTTP 服务不可用' }
    const url = this.joinUrl(this.config.endpoint.baseUrl, this.formatPath(path, model))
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
    googleGeminiAdapter: GoogleGeminiAdapterService
  }
}

export function apply(ctx: Context, config: Config) {
  ctx.plugin(GoogleGeminiAdapterService, config)
}
