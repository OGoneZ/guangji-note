import { test } from 'node:test'
import assert from 'node:assert/strict'
import { normalizeMath } from '../src/lib/markdown.ts'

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
