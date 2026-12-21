import { create } from 'zustand'
import { persist } from 'zustand/middleware'

interface SpendingBudgets {
  daily: Record<number, number>
  setBudget: (userId: number, quota: number) => void
}

export const useSpendingBudgets = create<SpendingBudgets>()(
  persist(
    (set) => ({
      daily: {},
      setBudget: (userId, quota) =>
        set((state) => {
          const daily = { ...state.daily }
          if (quota > 0) daily[userId] = quota
          else delete daily[userId]
          return { daily }
        }),
    }),
    { name: 'dashboard-spending-budgets' }
  )
)
