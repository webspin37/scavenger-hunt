import { expect, it } from 'vitest'
import { ITEM_TYPE } from './types'
import { shouldShowFor } from './App'

it('shows only the saved method for an Any item until the submission is removed', () => {
  const item = { item_type: ITEM_TYPE.any }
  const methods = ['checkoff', 'photo', 'video'] as const
  const visible = (submission?: { photo_path: string | null }) =>
    methods.filter(method => shouldShowFor(item, submission, method))

  expect(visible({ photo_path: 'saved.jpg' })).toEqual(['photo'])
  expect(visible({ photo_path: 'saved.mp4' })).toEqual(['video'])
  expect(visible({ photo_path: null })).toEqual(['checkoff'])
  expect(visible()).toEqual(methods)
})
