import { test } from 'node:test'
import assert from 'node:assert/strict'
import { linkifyCitations, normalizeMath } from '../src/lib/markdown.ts'

test('inline LaTeX delimiters become remark-math dollars', () => {
  assert.equal(
    normalizeMath('收益是 \\(3\\%\\sim10\\%\\) 之间。'),
    '收益是 $3\\%\\sim10\\%$ 之间。'
  )
})

test('display LaTeX delimiters become block math', () => {
  const source = '等于：\n\\[\n20\\text{ 万}\\times10\\%=2\\text{ 万/年}\n\\]\n结束'
  assert.equal(
    normalizeMath(source),
    '等于：\n\n$$\n20\\text{ 万}\\times10\\%=2\\text{ 万/年}\n$$\n\n结束'
  )
})

test('dollar math already in the right dialect is untouched', () => {
  const source = '公式 $a^2+b^2=c^2$ 与\n$$\nE=mc^2\n$$\n'
  assert.equal(normalizeMath(source), source)
})

test('code is never rewritten', () => {
  const source = '```python\nregex = r"\\[\nfoo\n\\]"\n```\n和 `\\(x\\)` 之外 \\(y\\)'
  const result = normalizeMath(source)
  assert.ok(result.includes('regex = r"\\[\nfoo\n\\]"'))
  assert.ok(result.includes('`\\(x\\)`'))
  assert.ok(result.includes('$y$'))
})

test('a note with no math is returned unchanged', () => {
  const source = '# 标题\n\n- 要点一\n- 要点二\n'
  assert.equal(normalizeMath(source), source)
})

test('a citation becomes the jump target on the sentence it supports', () => {
  assert.equal(
    linkifyCitations('记账本身最重要 [19:49]，其次是现金流 [1:02:03]。'),
    '记账本身最重要 [19:49](#seek=1189)，其次是现金流 [1:02:03](#seek=3723)。'
  )
})

test('article paragraph citations map to their real block id', () => {
  assert.equal(
    linkifyCitations('原文提到工具 [§3]，也提到取舍 [§9]。', [
      { block_id: 'b_3', label: '§3' },
      { block_id: 'b_9', label: '§9' },
    ]),
    '原文提到工具 [§3](#block=b_3)，也提到取舍 [§9](#block=b_9)。'
  )
})

test('a paragraph citation without a known block is left as plain text', () => {
  assert.equal(linkifyCitations('见 [§7]。', []), '见 [§7]。')
})

test('citations inside code are never turned into controls', () => {
  const source = '说明 [00:30]\n```\nlog = "[00:30]"\n```'
  const result = linkifyCitations(source)
  assert.ok(result.includes('[00:30](#seek=30)'))
  assert.ok(result.includes('log = "[00:30]"'))
})

test('ordinary markdown links and brackets are untouched', () => {
  const source = '看 [这个](https://example.com) 与 [备注]'
  assert.equal(linkifyCitations(source), source)
})
