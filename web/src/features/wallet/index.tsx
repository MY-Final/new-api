import { useQueryClient } from '@tanstack/react-query'
/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/
import { useNavigate } from '@tanstack/react-router'
import { Crown, ReceiptText } from 'lucide-react'
import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { useTranslation } from 'react-i18next'

import { SectionPageLayout } from '@/components/layout'
import { Button } from '@/components/ui/button'
import { useCustomPages } from '@/features/custom-pages/hooks/use-custom-pages'
import { useStatus } from '@/hooks/use-status'
import { useSystemConfig } from '@/hooks/use-system-config'
import { getSelf } from '@/lib/api'
import { cn } from '@/lib/utils'

import { AffiliateRewardsCard } from './components/affiliate-rewards-card'
import { AffiliateInviteesDialog } from './components/dialogs/affiliate-invitees-dialog'
import { BillingHistoryDialog } from './components/dialogs/billing-history-dialog'
import { CreemConfirmDialog } from './components/dialogs/creem-confirm-dialog'
import { PaymentConfirmDialog } from './components/dialogs/payment-confirm-dialog'
import { TransferDialog } from './components/dialogs/transfer-dialog'
import { PaymentRecoveryNotice } from './components/payment-recovery-notice'
import { RechargeFormCard } from './components/recharge-form-card'
import { RedemptionCard } from './components/redemption-card'
import { WalletFundingGuide } from './components/wallet-funding-guide'
import { WalletShopPanel } from './components/wallet-shop-panel'
import { WalletStatsCard } from './components/wallet-stats-card'
import { DEFAULT_DISCOUNT_RATE, PAYMENT_TYPES } from './constants'
import {
  useTopupInfo,
  usePayment,
  useAffiliate,
  useRedemption,
  useCreemPayment,
  useWaffoPayment,
  useWaffoPancakePayment,
} from './hooks'
import {
  getDefaultPaymentType,
  getMinTopupAmount,
  getPaymentMinimum,
  dispatchSelectedPayment,
} from './lib'
import type {
  UserWalletData,
  PaymentMethod,
  PresetAmount,
  CreemProduct,
  WaffoPayMethod,
} from './types'

interface WalletProps {
  initialShowHistory?: boolean
}

export function Wallet(props: WalletProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const [user, setUser] = useState<UserWalletData | null>(null)
  const [userLoading, setUserLoading] = useState(true)
  const [topupAmount, setTopupAmount] = useState(0)
  const [selectedPreset, setSelectedPreset] = useState<number | null>(null)
  const [selectedPaymentMethod, setSelectedPaymentMethod] =
    useState<PaymentMethod>()
  const [selectedWaffoMethodIndex, setSelectedWaffoMethodIndex] = useState<
    number | null
  >(null)
  const [paymentLoading, setPaymentLoading] = useState<string | null>(null)
  const [confirmDialogOpen, setConfirmDialogOpen] = useState(false)
  const [transferDialogOpen, setTransferDialogOpen] = useState(false)
  const [billingDialogOpen, setBillingDialogOpen] = useState(false)
  const [inviteesDialogOpen, setInviteesDialogOpen] = useState(false)
  const [redemptionCode, setRedemptionCode] = useState('')
  const [creemDialogOpen, setCreemDialogOpen] = useState(false)
  const [selectedCreemProduct, setSelectedCreemProduct] =
    useState<CreemProduct | null>(null)
  const walletFundingGuideRef = useRef<HTMLDivElement>(null)

  const { status } = useStatus()
  const { currency } = useSystemConfig()
  const { topupInfo, presetAmounts, loading: topupLoading } = useTopupInfo()
  const { links: customPages } = useCustomPages()

  // The page explicitly marked for the wallet is the shop; highlight is only a
  // sidebar style and may be used by several entries.
  const shopPage = useMemo(
    () => customPages.find((page) => page.inWallet) ?? null,
    [customPages]
  )

  // Calculate effective exchange rate - when display type is USD, use rate of 1
  const effectiveUsdExchangeRate = useMemo(() => {
    return currency?.quotaDisplayType === 'USD'
      ? 1
      : currency?.usdExchangeRate || 1
  }, [currency?.quotaDisplayType, currency?.usdExchangeRate])
  const {
    amount: paymentAmount,
    calculating,
    processing,
    calculatePaymentAmount,
    processPayment,
  } = usePayment()
  const {
    affiliateLink,
    loading: affiliateLoading,
    transferQuota,
    transferring,
  } = useAffiliate()
  const { redeeming, redeemCode } = useRedemption()
  const { processing: creemProcessing, processCreemPayment } = useCreemPayment()
  const { processing: waffoProcessing, processWaffoPayment } = useWaffoPayment()
  const { processing: pancakeProcessing, processWaffoPancakePayment } =
    useWaffoPancakePayment()

  // Fetch and refresh user data
  const fetchUser = useCallback(async () => {
    try {
      setUserLoading(true)
      const response = await getSelf()
      if (response.success && response.data) {
        setUser(response.data as UserWalletData)
      }
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error('Failed to fetch user data:', error)
    } finally {
      setUserLoading(false)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    queueMicrotask(() => {
      if (!cancelled) void fetchUser()
    })
    return () => {
      cancelled = true
    }
  }, [fetchUser])

  const refreshWallet = async () => {
    await Promise.all([
      fetchUser(),
      queryClient.invalidateQueries({ queryKey: ['user', 'self'] }),
      queryClient.invalidateQueries({ queryKey: ['billing-history'] }),
      queryClient.invalidateQueries({ queryKey: ['header-subscriptions'] }),
    ])
  }

  useEffect(() => {
    if (props.initialShowHistory) {
      queueMicrotask(() => setBillingDialogOpen(true))
      window.history.replaceState({}, '', window.location.pathname)
    }
  }, [props.initialShowHistory])

  // Initialize topup amount when topup info is loaded
  const topupAmountInitializedRef = useRef(false)
  useEffect(() => {
    if (topupInfo && !topupAmountInitializedRef.current) {
      topupAmountInitializedRef.current = true
      const minTopup = getMinTopupAmount(topupInfo)
      setTopupAmount(minTopup)

      // Calculate initial payment amount with default payment type
      const defaultPaymentType = getDefaultPaymentType(topupInfo)
      calculatePaymentAmount(minTopup, defaultPaymentType)
    }
  }, [topupInfo, calculatePaymentAmount])

  // Get current payment type (selected or default)
  function getCurrentPaymentType(amount: number) {
    if (
      selectedPaymentMethod &&
      amount >= getPaymentMinimum(topupInfo, selectedPaymentMethod)
    ) {
      return selectedPaymentMethod.type
    }
    return getDefaultPaymentType(topupInfo, amount)
  }

  // Handle preset selection
  const handleSelectPreset = (preset: PresetAmount) => {
    setTopupAmount(preset.value)
    setSelectedPreset(preset.value)
    calculatePaymentAmount(preset.value, getCurrentPaymentType(preset.value))
  }

  // Handle topup amount change
  const handleTopupAmountChange = (amount: number) => {
    setTopupAmount(amount)
    setSelectedPreset(null)
    calculatePaymentAmount(amount, getCurrentPaymentType(amount))
  }

  // Handle payment method selection
  const handlePaymentMethodSelect = async (
    method: PaymentMethod,
    waffoIndex: number | null = null
  ) => {
    if (topupAmount < getPaymentMinimum(topupInfo, method)) return
    setSelectedPaymentMethod(method)
    setSelectedWaffoMethodIndex(waffoIndex)
    setPaymentLoading(waffoIndex === null ? method.type : `waffo-${waffoIndex}`)

    try {
      // Calculate payment amount and show confirmation dialog
      const quote = await calculatePaymentAmount(topupAmount, method.type, true)
      if (quote > 0) setConfirmDialogOpen(true)
    } finally {
      setPaymentLoading(null)
    }
  }

  // Handle payment confirmation
  const handlePaymentConfirm = async () => {
    if (!selectedPaymentMethod) return

    const success = await dispatchSelectedPayment(
      selectedPaymentMethod,
      topupAmount,
      selectedWaffoMethodIndex,
      {
        regular: processPayment,
        waffo: processWaffoPayment,
        waffoPancake: processWaffoPancakePayment,
      }
    )

    if (success) {
      setConfirmDialogOpen(false)
      await refreshWallet()
    }
  }

  // Handle redemption
  const handleRedeem = async () => {
    if (!redemptionCode) return

    const success = await redeemCode(redemptionCode)
    if (success) {
      setRedemptionCode('')
      await refreshWallet()
    }
  }

  // Handle transfer
  const handleTransfer = async (amount: number) => {
    const success = await transferQuota(amount)
    if (success) {
      await refreshWallet()
    }
    return success
  }

  // Handle Creem product selection
  const handleCreemProductSelect = (product: CreemProduct) => {
    setSelectedCreemProduct(product)
    setCreemDialogOpen(true)
  }

  // Handle Creem payment confirmation
  const handleCreemConfirm = async () => {
    if (!selectedCreemProduct) return

    const success = await processCreemPayment(selectedCreemProduct.productId)
    if (success) {
      setCreemDialogOpen(false)
      setSelectedCreemProduct(null)
      await refreshWallet()
    }
  }

  const handleWaffoMethodSelect = (method: WaffoPayMethod, index: number) =>
    handlePaymentMethodSelect(
      { name: method.name, type: PAYMENT_TYPES.WAFFO, icon: method.icon },
      index
    )

  // Get discount rate for current topup amount
  const getDiscountRate = useCallback(() => {
    return topupInfo?.discount?.[topupAmount] || DEFAULT_DISCOUNT_RATE
  }, [topupInfo, topupAmount])

  return (
    <>
      <SectionPageLayout stackActionsOnMobile>
        <SectionPageLayout.Title>{t('Wallet')}</SectionPageLayout.Title>
        <SectionPageLayout.Actions>
          <Button
            variant='outline'
            size='sm'
            onClick={() => void navigate({ to: '/billing-history' })}
          >
            <ReceiptText aria-hidden='true' />
            {t('Top-up and redemption history')}
          </Button>
          <Button
            variant='outline'
            size='sm'
            onClick={() => void navigate({ to: '/subscription-plans' })}
          >
            <Crown aria-hidden='true' />
            {t('Subscription Plans')}
          </Button>
        </SectionPageLayout.Actions>
        <SectionPageLayout.Content>
          <div
            className={cn(
              'mx-auto flex w-full flex-col gap-4 sm:gap-5',
              shopPage ? 'max-w-none' : 'max-w-[100rem]'
            )}
          >
            <div
              className={cn(
                shopPage
                  ? 'grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(380px,520px)] xl:items-start'
                  : 'flex flex-col gap-4 sm:gap-5'
              )}
            >
              {shopPage && (
                <div className='order-2 min-w-0 xl:sticky xl:top-2 xl:order-1'>
                  <WalletShopPanel page={shopPage} />
                </div>
              )}

              <div
                className={cn(
                  '@container/wallet flex min-w-0 flex-col gap-4 sm:gap-5',
                  shopPage && 'order-1 xl:order-2'
                )}
              >
                <WalletStatsCard user={user} loading={userLoading} />

                <WalletFundingGuide
                  quota={user?.quota}
                  topupInfo={topupInfo}
                  onStartTopup={() => {
                    walletFundingGuideRef.current?.scrollIntoView({
                      behavior: 'smooth',
                      block: 'start',
                    })
                  }}
                />

                <PaymentRecoveryNotice
                  onViewHistory={() => setBillingDialogOpen(true)}
                  onStartTopup={() => {
                    walletFundingGuideRef.current?.scrollIntoView({
                      behavior: 'smooth',
                      block: 'start',
                    })
                  }}
                />

                {shopPage && (
                  <RedemptionCard
                    enabled={topupInfo?.enable_redemption !== false}
                    redemptionCode={redemptionCode}
                    onRedemptionCodeChange={setRedemptionCode}
                    onRedeem={handleRedeem}
                    redeeming={redeeming}
                    topupLink={topupInfo?.topup_link}
                  />
                )}

                <div className='flex min-w-0 flex-col gap-4 sm:gap-5'>
                  <div
                    ref={walletFundingGuideRef}
                    className='min-w-0 scroll-mt-4'
                  >
                    <RechargeFormCard
                      topupInfo={topupInfo}
                      hideRedemption={Boolean(shopPage)}
                      presetAmounts={presetAmounts}
                      selectedPreset={selectedPreset}
                      onSelectPreset={handleSelectPreset}
                      topupAmount={topupAmount}
                      onTopupAmountChange={handleTopupAmountChange}
                      paymentAmount={paymentAmount}
                      calculating={calculating}
                      onPaymentMethodSelect={handlePaymentMethodSelect}
                      paymentLoading={paymentLoading}
                      redemptionCode={redemptionCode}
                      onRedemptionCodeChange={setRedemptionCode}
                      onRedeem={handleRedeem}
                      redeeming={redeeming}
                      topupLink={topupInfo?.topup_link}
                      loading={topupLoading}
                      priceRatio={(status?.price as number) || 1}
                      usdExchangeRate={effectiveUsdExchangeRate}
                      onOpenBilling={() => setBillingDialogOpen(true)}
                      creemProducts={topupInfo?.creem_products}
                      enableCreemTopup={topupInfo?.enable_creem_topup}
                      onCreemProductSelect={handleCreemProductSelect}
                      enableWaffoTopup={topupInfo?.enable_waffo_topup}
                      waffoPayMethods={topupInfo?.waffo_pay_methods}
                      onWaffoMethodSelect={handleWaffoMethodSelect}
                      enableWaffoPancakeTopup={
                        topupInfo?.enable_waffo_pancake_topup
                      }
                    />
                  </div>

                  <AffiliateRewardsCard
                    user={user}
                    affiliateLink={affiliateLink}
                    onTransfer={() => setTransferDialogOpen(true)}
                    onViewInvitees={() => setInviteesDialogOpen(true)}
                    complianceConfirmed={
                      topupInfo?.payment_compliance_confirmed !== false
                    }
                    loading={affiliateLoading}
                    compact={Boolean(shopPage)}
                  />
                </div>
              </div>
            </div>
          </div>
        </SectionPageLayout.Content>
      </SectionPageLayout>

      <PaymentConfirmDialog
        open={confirmDialogOpen}
        onOpenChange={setConfirmDialogOpen}
        onConfirm={handlePaymentConfirm}
        topupAmount={topupAmount}
        paymentAmount={paymentAmount}
        paymentMethod={selectedPaymentMethod}
        calculating={calculating}
        processing={processing || waffoProcessing || pancakeProcessing}
        discountRate={getDiscountRate()}
        usdExchangeRate={effectiveUsdExchangeRate}
      />

      <TransferDialog
        open={transferDialogOpen}
        onOpenChange={setTransferDialogOpen}
        onConfirm={handleTransfer}
        availableQuota={user?.aff_quota ?? 0}
        transferring={transferring}
      />

      <BillingHistoryDialog
        open={billingDialogOpen}
        onOpenChange={setBillingDialogOpen}
      />

      <AffiliateInviteesDialog
        open={inviteesDialogOpen}
        onOpenChange={setInviteesDialogOpen}
      />

      <CreemConfirmDialog
        open={creemDialogOpen}
        onOpenChange={setCreemDialogOpen}
        onConfirm={handleCreemConfirm}
        product={selectedCreemProduct}
        processing={creemProcessing}
      />
    </>
  )
}
