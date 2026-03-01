import { Context, Schema, Service } from 'koishi'

/**
 *
 * @description 插件名称标识
 */
export const name = 'waveyo-renderer'

/**
 *
 * @description Renderer 默认配置
 */
const RENDERER_DEFAULTS = {
  maxLength: 500,
  splitChars: ['\n', '。', '！', '？'],
  minIntervalMs: 200,
  supportsMarkdown: true,
}

export interface Config {
  segment: {
    maxLength: number
    splitChars: string[]
  }
  rate: {
    minIntervalMs: number
  }
  capabilities: {
    supportsMarkdown: boolean
  }
}

/**
 *
 * @description Renderer 配置 Schema
 */
export const Config: Schema<Config> = Schema.object({
  segment: Schema.object({
    maxLength: Schema.number().description('单段最大长度').min(1).default(RENDERER_DEFAULTS.maxLength),
    splitChars: Schema.array(Schema.string()).description('优先分割字符').default(RENDERER_DEFAULTS.splitChars),
  }),
  rate: Schema.object({
    minIntervalMs: Schema.number().description('分段发送最小间隔毫秒').min(0).default(RENDERER_DEFAULTS.minIntervalMs),
  }),
  capabilities: Schema.object({
    supportsMarkdown: Schema.boolean().description('是否支持 Markdown').default(RENDERER_DEFAULTS.supportsMarkdown),
  }),
})

export interface RendererSegmentInput {
  text: string
  traceId?: string
}

export interface RendererSegmentOutput {
  text: string
  segments: string[]
  traceId?: string
}

export interface RendererScheduleInput {
  segments: string[]
  traceId?: string
}

export interface RendererScheduleItem {
  index: number
  delayMs: number
  text: string
}

export class RendererService extends Service {
  declare config: Config

  /**
   *
   * @description 构建 Renderer 服务
   * @param ctx Koishi 上下文
   * @param config 插件配置
   */
  constructor(ctx: Context, config: Config) {
    super(ctx, 'renderer', true)
    this.config = config
  }

  /**
   *
   * @description 拆分文本片段
   * @param input 分段输入
   * @returns 分段结果
   */
  segment(input: RendererSegmentInput): RendererSegmentOutput {
    const text = this.normalizeText(input.text)
    if (!text) {
      return { text: '', segments: [], traceId: input.traceId }
    }
    const segments = this.splitText(text)
    return { text, segments, traceId: input.traceId }
  }

  /**
   *
   * @description 生成发送节奏计划
   * @param input 分段输入
   * @returns 计划列表
   */
  schedule(input: RendererScheduleInput): RendererScheduleItem[] {
    const segments = this.normalizeSegments(input.segments)
    return segments.map((text, index) => ({
      index,
      delayMs: index === 0 ? 0 : this.config.rate.minIntervalMs,
      text,
    }))
  }

  /**
   *
   * @description 获取能力说明
   * @returns 能力配置
   */
  capabilities() {
    return this.config.capabilities
  }

  /**
   *
   * @description 分段算法
   * @param text 输入文本
   * @returns 分段列表
   */
  private splitText(text: string): string[] {
    const maxLength = Math.max(1, Math.floor(this.config.segment.maxLength))
    if (text.length <= maxLength) return [text]
    const splitChars = this.normalizeSplitChars(this.config.segment.splitChars)
    const segments: string[] = []
    let buffer = ''
    for (const char of text) {
      buffer += char
      if (buffer.length >= maxLength) {
        segments.push(buffer)
        buffer = ''
        continue
      }
      if (splitChars.includes(char) && buffer.length >= Math.floor(maxLength * 0.6)) {
        segments.push(buffer)
        buffer = ''
      }
    }
    if (buffer) segments.push(buffer)
    return segments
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
   * @description 规范化分段列表
   * @param segments 原始片段
   * @returns 处理后的片段
   */
  private normalizeSegments(segments?: string[]) {
    if (!Array.isArray(segments)) return []
    return segments.map((segment) => this.normalizeText(segment)).filter((segment) => segment.length > 0)
  }

  /**
   *
   * @description 规范化分割字符
   * @param chars 分割字符数组
   * @returns 处理后的字符数组
   */
  private normalizeSplitChars(chars?: string[]) {
    if (!Array.isArray(chars)) return []
    return Array.from(new Set(chars.map((char) => this.normalizeText(char)).filter((char) => char.length > 0)))
  }
}

declare module 'koishi' {
  interface Context {
    renderer: RendererService
  }
}

/**
 *
 * @description 插件入口
 * @param ctx Koishi 上下文
 * @param config 插件配置
 */
export function apply(ctx: Context, config: Config) {
  ctx.plugin(RendererService, config)
}
