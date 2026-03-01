import { Context, Schema, Service } from 'koishi'

export const name = 'waveyo-openai-like-adapter'

export const inject = { optional: ['http'] }

const OPENAI_LIKE_DEFAULTS = {
  timeoutMs: 30000,
  defaultModel: 'gpt-4o-mini',
  routingStrategy: 'round-robin' as const,
  defaultEndpointId: 'default',
}

type RoutingStrategy = 'fixed' | 'round-robin' | 'random'

export interface EndpointConfig {
  id: string
  baseUrl: string
  chatPath: string
  embeddingsPath: string
  apiKey: string
  header: string
  prefix: string
  models: string[]
  headers: Record<string, string>
}

export interface Config {
  endpoints: EndpointConfig[]
  routing: {
    strategy: RoutingStrategy
    defaultEndpointId: string
  }
  model: {
    defaultModel: string
  }
  request: {
    timeoutMs: number
  }
  headers: Record<string, string>
}

export const Config: Schema<Config> = Schema.object({
  endpoints: Schema.array(
    Schema.object({
      id: Schema.string().description('Endpoint 标识').default(''),
      baseUrl: Schema.string().description('API 基础地址').default('https://api.openai.com/v1'),
      chatPath: Schema.string().description('对话接口路径').default('/chat/completions'),
      embeddingsPath: Schema.string().description('向量接口路径').default('/embeddings'),
      apiKey: Schema.string().role('secret').description('API Key').default(''),
      header: Schema.string().description('鉴权 Header 名称').default('Authorization'),
      prefix: Schema.string().description('鉴权前缀').default('Bearer'),
      models: Schema.array(Schema.string()).description('该 Endpoint 可用模型').default([]),
      headers: Schema.dict(Schema.string()).description('Endpoint 额外请求头').default({}),
    })
  ).description('Endpoint 列表').default([
    {
      id: OPENAI_LIKE_DEFAULTS.defaultEndpointId,
      baseUrl: 'https://api.openai.com/v1',
      chatPath: '/chat/completions',
      embeddingsPath: '/embeddings',
      apiKey: '',
      header: 'Authorization',
      prefix: 'Bearer',
      models: [],
      headers: {},
    },
  ]),
  routing: Schema.object({
    strategy: Schema.union([
      Schema.const('fixed').description('固定'),
      Schema.const('round-robin').description('轮询'),
      Schema.const('random').description('随机'),
    ]).description('Endpoint 轮换策略').default(OPENAI_LIKE_DEFAULTS.routingStrategy),
    defaultEndpointId: Schema.string().description('固定策略 Endpoint 标识').default(OPENAI_LIKE_DEFAULTS.defaultEndpointId),
  }),
  model: Schema.object({
    defaultModel: Schema.string().description('默认模型名称').default(OPENAI_LIKE_DEFAULTS.defaultModel),
  }),
  request: Schema.object({
    timeoutMs: Schema.number().description('请求超时毫秒').min(1000).default(OPENAI_LIKE_DEFAULTS.timeoutMs),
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

export class OpenAILikeAdapterService extends Service {
  declare config: Config
  endpointIndex = 0

  constructor(ctx: Context, config: Config) {
    super(ctx, 'openaiLikeAdapter', true)
    this.config = config
  }

  models() {
    const list = new Set<string>()
    for (const endpoint of this.normalizeEndpoints()) {
      for (const model of endpoint.models) {
        const normalized = this.normalizeText(model)
        if (normalized) list.add(normalized)
      }
    }
    if (this.config.model.defaultModel) list.add(this.config.model.defaultModel)
    return Array.from(list)
  }

  async infer(input: AdapterInferInput): Promise<AdapterInferOutput> {
    const model = input.model || this.config.model.defaultModel
    const endpoint = this.selectEndpoint(model)
    const body = {
      model,
      messages: [{ role: 'user', content: input.text }],
      temperature: input.temperature,
      max_tokens: input.maxTokens,
    }
    const { data, error } = await this.postJson(endpoint, endpoint.chatPath, body, model)
    if (error || !data) {
      return { text: '', model, traceId: input.traceId, raw: error ?? data }
    }
    const message = data?.choices?.[0]?.message?.content
    const text = typeof message === 'string' ? message : ''
    return { text, model, traceId: input.traceId, raw: data }
  }

  async embeddings(input: AdapterEmbeddingInput): Promise<AdapterEmbeddingOutput> {
    const model = input.model || this.config.model.defaultModel
    const endpoint = this.selectEndpoint(model)
    const body = { model, input: input.text }
    const { data, error } = await this.postJson(endpoint, endpoint.embeddingsPath, body, model)
    if (error || !data) {
      return { vector: [], model, raw: error ?? data }
    }
    const vector = Array.isArray(data?.data?.[0]?.embedding) ? data.data[0].embedding : []
    return { vector, model, raw: data }
  }

  private async postJson(endpoint: EndpointConfig, path: string, body: unknown, model: string) {
    const http = (this.ctx as any).http
    if (!http) return { data: null, error: 'HTTP 服务不可用' }
    const url = this.joinUrl(endpoint.baseUrl, this.formatPath(path, model))
    try {
      const data = await http.post(url, body, {
        headers: this.buildHeaders(endpoint),
        responseType: 'json',
        timeout: this.config.request.timeoutMs,
      })
      return { data, error: null }
    } catch (error) {
      return { data: null, error }
    }
  }

  private buildHeaders(endpoint: EndpointConfig) {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...this.config.headers,
      ...endpoint.headers,
    }
    const apiKey = endpoint.apiKey?.trim()
    if (apiKey) {
      const prefix = endpoint.prefix?.trim()
      headers[endpoint.header] = prefix ? `${prefix} ${apiKey}` : apiKey
    }
    return headers
  }

  private selectEndpoint(model: string) {
    const endpoints = this.normalizeEndpoints()
    if (!endpoints.length) {
      return {
        id: OPENAI_LIKE_DEFAULTS.defaultEndpointId,
        baseUrl: 'https://api.openai.com/v1',
        chatPath: '/chat/completions',
        embeddingsPath: '/embeddings',
        apiKey: '',
        header: 'Authorization',
        prefix: 'Bearer',
        models: [],
        headers: {},
      }
    }
    const matched = this.filterEndpointsByModel(endpoints, model)
    const strategy = this.normalizeText(this.config.routing.strategy).toLowerCase()
    if (strategy === 'fixed') {
      const fixed = endpoints.find((item) => item.id === this.config.routing.defaultEndpointId)
      return fixed || matched[0] || endpoints[0]
    }
    if (strategy === 'random') {
      const list = matched.length ? matched : endpoints
      return list[Math.floor(Math.random() * list.length)]
    }
    const list = matched.length ? matched : endpoints
    const index = this.endpointIndex % list.length
    this.endpointIndex = (this.endpointIndex + 1) % list.length
    return list[index]
  }

  private filterEndpointsByModel(endpoints: EndpointConfig[], model: string) {
    const normalized = this.normalizeText(model)
    if (!normalized) return endpoints
    const matched = endpoints.filter((endpoint) => {
      if (!endpoint.models.length) return false
      return endpoint.models.map((item) => this.normalizeText(item)).includes(normalized)
    })
    return matched.length ? matched : endpoints
  }

  private normalizeEndpoints() {
    if (!Array.isArray(this.config.endpoints)) return []
    return this.config.endpoints
      .map((endpoint, index) => ({
        id: this.normalizeText(endpoint.id) || `endpoint-${index + 1}`,
        baseUrl: this.normalizeText(endpoint.baseUrl),
        chatPath: this.normalizeText(endpoint.chatPath),
        embeddingsPath: this.normalizeText(endpoint.embeddingsPath),
        apiKey: this.normalizeText(endpoint.apiKey),
        header: this.normalizeText(endpoint.header) || 'Authorization',
        prefix: this.normalizeText(endpoint.prefix) || 'Bearer',
        models: Array.isArray(endpoint.models) ? endpoint.models : [],
        headers: endpoint.headers || {},
      }))
      .filter((endpoint) => endpoint.baseUrl.length > 0)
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

  private normalizeText(value?: string) {
    if (!value) return ''
    return String(value).trim()
  }
}

declare module 'koishi' {
  interface Context {
    openaiLikeAdapter: OpenAILikeAdapterService
  }
}

export function apply(ctx: Context, config: Config) {
  ctx.plugin(OpenAILikeAdapterService, config)
}
