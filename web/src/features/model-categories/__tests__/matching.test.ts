import { describe, expect, test } from 'vitest'

import { resolveChannelCategories, type ModelCategoryConfig } from '..'

const common = {
  icon: '',
  color: '#abcdef',
  enabled: true,
  visible: true,
  models: [],
}
const config: ModelCategoryConfig = {
  revision: '1',
  categories: [
    {
      ...common,
      id: 'chat',
      name: 'Chat',
      sort: 2,
      patterns: ['gpt-*', '*/claude-*-latest'],
    },
    {
      ...common,
      id: 'custom',
      name: 'Custom',
      sort: 1,
      patterns: ['a+b.*', 'abc*bc'],
      models: ['internal-v2'],
      visible: false,
    },
    {
      ...common,
      id: 'off',
      name: 'Disabled',
      sort: 0,
      patterns: ['*'],
      enabled: false,
    },
  ],
  overrides: { 2: ['custom', 'off'], 3: [] },
}

describe('channel model categories', () => {
  test.each([
    {
      id: 1,
      models: ['vendor/Claude-v1-latest', 'internal-v2', 'GPT-4o'],
      expected: ['custom', 'chat'],
    },
    { id: 1, models: ['a+b.1'], expected: ['custom'] },
    { id: 1, models: ['INTERNAL-V2'], expected: [] },
    {
      id: 1,
      models: ['aabX', 'abc', 'vendor/claude-v1-latest-test', 'internal-v21'],
      expected: [],
    },
    { id: 2, models: ['gpt-4o'], expected: ['custom'] },
    { id: 3, models: ['gpt-4o'], expected: [] },
  ])('resolves $models for channel $id', ({ id, models, expected }) => {
    expect(
      resolveChannelCategories(config, id, models).map((item) => item.id)
    ).toEqual(expected)
  })
})
