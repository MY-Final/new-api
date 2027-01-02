import { createFileRoute } from '@tanstack/react-router'

import { FreeEggsPage } from '@/features/entertainment/free-eggs'

export const Route = createFileRoute('/_authenticated/entertainment/free-eggs')(
  {
    component: FreeEggsPage,
  }
)
