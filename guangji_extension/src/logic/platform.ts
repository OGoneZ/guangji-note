import type { Platform } from './types'

export function detectPlatform(url: string | undefined | null): Platform | null {
  if (!url)
    return null
  try {
    const { hostname, pathname, protocol } = new URL(url)
    if (protocol !== 'https:' && protocol !== 'http:')
      return null
    const is = (domain: string) => hostname === domain || hostname.endsWith(`.${domain}`)
    if (is('b23.tv') || (is('bilibili.com') && pathname.startsWith('/video/')))
      return 'bilibili'
    if (is('youtu.be') || (is('youtube.com') && /^\/(?:watch|shorts)(?:\/|$)/.test(pathname)))
      return 'youtube'
    if (is('douyin.com'))
      return 'douyin'
    if (is('kuaishou.com'))
      return 'kuaishou'
    if (hostname === 'mp.weixin.qq.com')
      return 'wechat'
    if (is('xiaohongshu.com') || is('rednote.com') || is('xhslink.com') || is('xhslink.cn'))
      return 'xiaohongshu'
  }
  catch { /* Non-URL browser pages are not collectible. */ }
  return null
}

export function collectionPlatform(url: string): Platform | null {
  return detectPlatform(url) ?? (/^https?:\/\//i.test(url) ? 'web' : null)
}

export const PLATFORM_LABELS: Record<Platform, string> = {
  bilibili: '哔哩哔哩',
  youtube: 'YouTube',
  douyin: '抖音',
  kuaishou: '快手',
  wechat: '微信公众号',
  xiaohongshu: '小红书',
  web: '网页',
  local: '本地',
}
