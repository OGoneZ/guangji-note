"""Validation and credential-safe diagnostics for user-owned service endpoints."""
from urllib.parse import urlsplit

import httpx
from openai import APIConnectionError, APIStatusError, APITimeoutError


def http_endpoint(value: str) -> str:
    value = value.strip().rstrip('/')
    parsed = urlsplit(value)
    if parsed.scheme not in ('http', 'https') or not parsed.hostname or parsed.username or parsed.password or parsed.query or parsed.fragment:
        raise ValueError('请填写完整的 HTTP(S) 服务地址，不包含密钥、查询参数或片段')
    return value


def connection_error(exc: Exception) -> str:
    # Never return upstream bodies, URLs, headers or exception text: gateways may
    # echo credentials in any of them.
    if isinstance(exc, (httpx.TimeoutException, APITimeoutError)):
        return '连接超时，请检查服务地址、网络或代理后重试'
    status = getattr(exc, 'status_code', None)
    if isinstance(exc, httpx.HTTPStatusError):
        status = exc.response.status_code
    if isinstance(exc, (httpx.HTTPStatusError, APIStatusError)):
        return {
            401: '认证失败，请检查 API Key', 403: '没有访问权限，请检查密钥权限',
            404: '接口或模型不存在，请检查地址和模型名称；也可以手动输入模型',
            413: '测试音频过大，请换用更短的音频',
            429: '服务请求受限或额度不足，请稍后重试',
        }.get(status, f'服务返回 HTTP {status}，请检查接口协议与模型配置')
    if isinstance(exc, (httpx.TransportError, APIConnectionError)):
        return '无法连接服务，请检查地址、网络、证书或代理'
    return '服务未返回有效结果，请检查接口协议、模型名称或音频内容'
