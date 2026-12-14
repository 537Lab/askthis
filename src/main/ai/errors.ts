import { LOCAL_PROVIDER_URL } from '@shared/presets'

export interface ClassifiedAIError {
  code: string
  retryable: boolean
}

/**
 * 将 HTTP 状态码与底层网络报错归类为面向用户的结构化错误码与重试策略
 */
export function classifyAIError(
  status: number | undefined,
  rawMessage: string,
  baseUrl: string,
  apiCode?: string
): ClassifiedAIError {
  if (status === 401 || status === 403) {
    return { code: 'AUTH_FAILED', retryable: false }
  }
  if (status === 402) {
    return { code: 'INSUFFICIENT_QUOTA', retryable: false }
  }
  if (status === 404) {
    return { code: 'ENDPOINT_OR_MODEL_NOT_FOUND', retryable: false }
  }
  if (apiCode === 'authentication_error' || apiCode === 'permission_error') {
    return { code: 'AUTH_FAILED', retryable: false }
  }
  if (apiCode === 'insufficient_quota' || apiCode === 'billing_error' || apiCode === 'credit_balance_too_low') {
    return { code: 'INSUFFICIENT_QUOTA', retryable: false }
  }
  if (status === 429) {
    return { code: 'RATE_LIMITED', retryable: true }
  }
  if (status != null && status >= 500 && status <= 599) {
    return { code: 'UPSTREAM_UNAVAILABLE', retryable: true }
  }
  if (status != null && status >= 400 && status <= 499) {
    return { code: '', retryable: false }
  }

  if (apiCode === 'rate_limit_exceeded' || apiCode === 'rate_limit_error') {
    return { code: 'RATE_LIMITED', retryable: true }
  }
  if (apiCode === 'overloaded_error' || apiCode === 'api_error' || apiCode === 'server_error') {
    return { code: 'UPSTREAM_UNAVAILABLE', retryable: true }
  }

  const msg = rawMessage.toLowerCase()
  const refused = /econnrefused|connection[ _]refused|fetch failed/.test(msg)
  if (refused && LOCAL_PROVIDER_URL.test(baseUrl)) {
    return { code: 'LOCAL_SERVER_OFFLINE', retryable: false }
  }
  if (refused || /enotfound|econnreset|etimedout|err_proxy|network|socket/.test(msg)) {
    return { code: 'NETWORK_ERROR', retryable: true }
  }
  return { code: '', retryable: false }
}
