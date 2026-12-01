<template>
  <section class="delivery-card sign-panel" data-testid="visit-sign-panel">
    <h3>到访凭据签收（定位交付带来的资料）</h3>
    <p class="hint">
      这里只列出<b>当次实际已发出</b>、且未作废的交付凭据；草稿包、已作废包和其他人的包不会出现，不能据此签收。
    </p>
    <p v-if="!receivable.length" class="empty-state">当前没有待签收的已发出到访凭据。</p>
    <article
      v-for="line in receivable"
      :key="`${line.pkg.id}-${line.item.visitId}`"
      class="sign-line"
      :data-testid="`signline-${line.pkg.id}-${line.item.visitId}`"
    >
      <div class="sign-meta">
        <strong>{{ labelOf(line.item.visitId) }}</strong>
        <span class="meta-line">
          交付包 {{ line.pkg.packageNo }} · 实际接收人
          <b :data-testid="signReceiverTest(line)">{{ line.pkg.receiverSnapshot }}</b>
          · 发出于 {{ line.pkg.sentAt }}
        </span>
        <span class="coord-chip">签收核对坐标：{{ coordOf(line.item.locationId) }}</span>
      </div>
      <div class="page-actions">
        <button
          class="btn primary"
          type="button"
          :data-testid="`panel-sign-${line.pkg.id}-${line.item.visitId}`"
          @click="sign(line.pkg.id, line.item.visitId)"
        >核对无误，签收</button>
        <button
          class="btn ghost"
          type="button"
          :data-testid="`panel-return-${line.pkg.id}-${line.item.visitId}`"
          @click="returnOne(line.pkg.id, line.item.visitId)"
        >到访页退回</button>
      </div>
    </article>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'

import { getDeliveryState, returnDeliveryVisit, signDeliveryVisit } from '@/api/delivery-service'
import { listRows } from '@/data/local-store'
import type { DeliveryItem, DeliveryPackage, DeliveryState, EntryRow } from '@/data/types'
import { locationForVisit, visitLabel } from '@/domain/delivery'

const emit = defineEmits<{ (event: 'notice', payload: { ok: boolean; message: string }): void }>()

const state = ref<DeliveryState>({ requests: [], packages: [], blocks: [] })
const visits = ref<EntryRow[]>([])
const locations = ref<EntryRow[]>([])

type ReceivableLine = { pkg: DeliveryPackage; item: DeliveryItem }

/** 只取已发出、未作废、凭据仍待签收的行——草稿和另一个人的包天然进不来。 */
const receivable = computed<ReceivableLine[]>(() =>
  state.value.packages
    .filter((pkg) => pkg.sentAt && !pkg.voidedAt)
    .flatMap((pkg) =>
      pkg.items
        .filter((item) => item.status === '待签收')
        .map((item) => ({ pkg, item })),
    ),
)

function reload() {
  state.value = getDeliveryState()
  visits.value = listRows('visit')
  locations.value = listRows('location')
}

function labelOf(visitId: number): string {
  const visit = visits.value.find((row) => Number(row.id) === Number(visitId))
  return visit ? visitLabel(visit) : `到访#${visitId}`
}

function coordOf(locationId: number | null): string {
  if (locationId === null) {
    return '无挂接坐标'
  }
  const location = locations.value.find((row) => Number(row.id) === Number(locationId))
  if (location) {
    return String(location['经纬坐标'])
  }
  // 防止凭范围外坐标签收：找不到挂接定位时直接暴露问题。
  return '未在定位记录中找到（拒绝签收）'
}

function locationOfVisit(visitId: number): EntryRow | undefined {
  const visit = visits.value.find((row) => Number(row.id) === Number(visitId))
  return visit ? locationForVisit({ visits: visits.value, locations: locations.value }, visit) : undefined
}

function signReceiverTest(line: ReceivableLine): string {
  return `panel-receiver-${line.pkg.id}-${line.item.visitId}`
}

function sign(packageId: number, visitId: number) {
  const visit = visits.value.find((row) => Number(row.id) === Number(visitId))
  const linked = locationOfVisit(visitId)
  if (visit && !linked) {
    emit('notice', { ok: false, message: `到访 ${visit['登记编号']} 缺少挂接定位，不能签收` })
    return
  }
  const result = signDeliveryVisit(packageId, visitId)
  emit('notice', result)
  reload()
}

function returnOne(packageId: number, visitId: number) {
  const reason = window.prompt('退回原因（到访页退回）', '凭据与现场情况不符')
  const result = returnDeliveryVisit(packageId, visitId, reason ?? '')
  emit('notice', result)
  reload()
}

defineExpose({ reload })
onMounted(reload)
</script>
