<template>
  <section class="page delivery-page" data-module="delivery">
    <header class="page-head">
      <div>
        <h2>定位交付工作台</h2>
        <p class="page-desc">
          按接收人生成定位交付包：同一次下载的接收人与定位范围始终对应。北坡仅披露已核对的到访坐标，
          换人后旧接收人不能再通过新下载取得北坡坐标。
        </p>
      </div>
      <div class="page-actions">
        <button class="btn ghost" data-testid="reset-delivery" type="button" @click="resetAll">重置交付数据</button>
      </div>
    </header>

    <p v-if="message" class="status-banner" :class="messageOk ? 'ok' : 'err'" data-testid="delivery-message">
      {{ message }}
    </p>

    <div class="stat-row">
      <article class="stat-card">
        <span class="stat-label">下载申请</span>
        <strong class="stat-value">{{ state.requests.length }}</strong>
      </article>
      <article class="stat-card">
        <span class="stat-label">已生成交付包</span>
        <strong class="stat-value">{{ state.packages.length }}</strong>
      </article>
      <article class="stat-card">
        <span class="stat-label">已发出</span>
        <strong class="stat-value">{{ sentCount }}</strong>
      </article>
      <article class="stat-card">
        <span class="stat-label">已作废（换人冲突）</span>
        <strong class="stat-value">{{ voidedCount }}</strong>
      </article>
      <article class="stat-card">
        <span class="stat-label">阻断接收人</span>
        <strong class="stat-value">{{ state.blocks.length }}</strong>
      </article>
    </div>

    <!-- 1. 发起下载申请 -->
    <section class="delivery-card">
      <h3>1. 发起定位下载</h3>
      <p class="hint">先选定接收人和本次定位范围；北坡只有经过核对的到访可纳入，其余定位坐标不会进包。</p>
      <form class="request-form" @submit.prevent="submitRequest">
        <label class="create-field">
          <span>接收人员</span>
          <input v-model="form.receiver" data-testid="request-receiver" list="receiver-options" placeholder="例如：乙" required />
          <datalist id="receiver-options">
            <option v-for="name in receiverNames" :key="name" :value="name" />
          </datalist>
        </label>
        <fieldset class="visit-pick">
          <legend>定位范围（勾选到访，可展开查看挂接坐标）</legend>
          <label v-for="visit in visits" :key="String(visit.id)" class="visit-option" :class="{ north: isNorth(visit) }">
            <input
              type="checkbox"
              :value="Number(visit.id) as number"
              v-model="form.visitIds"
              :data-testid="`pick-visit-${visit.id}`"
            />
            <span class="visit-main">
              <strong>{{ visit['点位名称'] }}</strong>
              <em>{{ visit['登记编号'] }} · {{ visit['到访时刻'] }} · {{ visit['观察人员'] }}</em>
              <small>{{ visit['附注'] }}</small>
            </span>
            <span v-if="locationOf(visit)" class="coord-chip" :data-testid="`coord-${visit.id}`">
              坐标 {{ locationOf(visit)!['经纬坐标'] }}
            </span>
            <span v-else class="coord-chip empty">无挂接坐标</span>
          </label>
        </fieldset>
        <div class="page-actions">
          <button class="btn primary" data-testid="submit-request" type="submit">发起下载申请</button>
        </div>
      </form>
    </section>

    <!-- 2. 下载申请与交付包 -->
    <section class="delivery-card">
      <h3>2. 下载申请与交付包</h3>
      <p v-if="!state.requests.length" class="empty-state">还没有下载申请。</p>

      <article v-for="request in state.requests" :key="request.requestId" class="request-block" :data-testid="`request-${request.requestId}`">
        <header class="request-head">
          <div>
            <strong>{{ request.requestId }}</strong>
            <span class="meta-line">发起于 {{ request.createdAt }} · 当前接收人：
              <b data-testid="current-receiver">{{ request.receiver }}</b>
            </span>
          </div>
          <div class="page-actions">
            <button class="btn" type="button" @click="openGenerate(request.requestId)">生成定位交付包</button>
            <button class="btn ghost" type="button" @click="openChangeReceiver(request.requestId)">变更接收人</button>
          </div>
        </header>

        <ul class="scope-list">
          <li v-for="vid in request.visitIds" :key="vid">
            {{ labelOf(vid) }}
            <span v-if="isNorthById(vid)" class="tag north-tag">北坡</span>
          </li>
        </ul>

        <div v-for="pkg in packagesOf(request.requestId)" :key="pkg.id" class="package-box" :data-testid="`package-${pkg.id}`" :data-status="packageState(pkg).key">
          <header class="package-head">
            <div>
              <strong>{{ pkg.packageNo }}</strong>
              <span class="state-pill" :class="packageState(pkg).key">{{ packageState(pkg).text }}</span>
              <span v-if="pkg.resendOfId" class="tag">补发自主包 #{{ pkg.resendOfId }}</span>
            </div>
            <div class="page-actions">
              <button
                v-if="!pkg.sentAt && !pkg.voidedAt"
                class="btn primary"
                type="button"
                :data-testid="`send-${pkg.id}`"
                @click="sendPkg(pkg.id)"
              >发出交付包</button>
              <button
                v-if="!pkg.voidedAt"
                class="btn"
                type="button"
                :data-testid="`download-${pkg.id}`"
                @click="downloadPkg(pkg.id)"
              >下载定位交付包</button>
              <button
                v-if="hasRejected(pkg)"
                class="btn"
                type="button"
                :data-testid="`resend-${pkg.id}`"
                @click="resend(pkg.id)"
              >按退回到访补发</button>
            </div>
          </header>
          <dl class="package-facts">
            <div><dt>生成时锁定接收人</dt><dd data-testid="locked-receiver">{{ pkg.receiverSnapshot }}</dd></div>
            <div><dt>申请单当前接收人</dt><dd>{{ pkg.receiverCurrent }}</dd></div>
            <div><dt>生成时刻</dt><dd>{{ pkg.createdAt }}</dd></div>
            <div><dt>发出时刻</dt><dd>{{ pkg.sentAt || '尚未发出（仅生成文件）' }}</dd></div>
            <div v-if="pkg.voidedAt"><dt>作废</dt><dd class="err">{{ pkg.voidedAt }} — {{ pkg.voidReason }}</dd></div>
          </dl>
          <p class="hint">范围说明：{{ pkg.scopeNote || '（无）' }}</p>
          <table class="data-table item-table">
            <thead>
              <tr><th>到访凭据</th><th>挂接定位坐标</th><th>凭据状态</th><th>签收/退回</th></tr>
            </thead>
            <tbody>
              <tr v-for="item in pkg.items" :key="item.visitId" :data-testid="`item-${pkg.id}-${item.visitId}`">
                <td>{{ labelOf(item.visitId) }}</td>
                <td>{{ coordOf(item.locationId) }}</td>
                <td>
                  <span class="state-pill" :class="item.status">{{ item.status }}</span>
                  <small v-if="item.returnReason" class="err">退回原因：{{ item.returnReason }}</small>
                </td>
                <td class="row-actions">
                  <button
                    class="link"
                    type="button"
                    :disabled="!canReceive(pkg) || item.status !== '待签收'"
                    :data-testid="`sign-${pkg.id}-${item.visitId}`"
                    @click="sign(pkg.id, item.visitId)"
                  >逐条签收</button>
                  <button
                    class="link danger"
                    type="button"
                    :disabled="!canReceive(pkg) || item.status !== '待签收'"
                    :data-testid="`return-${pkg.id}-${item.visitId}`"
                    @click="returnOne(pkg.id, item.visitId)"
                  >到访页退回</button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </article>
    </section>

    <!-- 3. 接收人阻断名单 -->
    <section class="delivery-card">
      <h3>3. 换人后的披露限制</h3>
      <p v-if="!state.blocks.length" class="empty-state">暂无受限接收人。</p>
      <table v-else class="data-table">
        <thead><tr><th>受限接收人</th><th>限制原因</th><th>生效时刻</th></tr></thead>
        <tbody>
          <tr v-for="block in state.blocks" :key="block.receiver" :data-testid="`block-${block.receiver}`">
            <td>{{ block.receiver }}</td><td>{{ block.reason }}</td><td>{{ block.createdAt }}</td>
          </tr>
        </tbody>
      </table>
    </section>

    <!-- 4. 交付记录（不可变快照） -->
    <section class="delivery-card">
      <h3>4. 交付记录回查</h3>
      <p class="hint">交付记录只反映每次生成/发出时的实际情况，更换接收人不会改写历史交付。</p>
      <table class="data-table">
        <thead>
          <tr>
            <th>交付包编号</th><th>当时接收人（快照）</th><th>当前接收人</th>
            <th>包含到访</th><th>是否已发出</th><th>是否完成签收</th><th>凭据状态</th><th>记录状态</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="pkg in state.packages" :key="`log-${pkg.id}`" :data-testid="`logrow-${pkg.id}`">
            <td>{{ pkg.packageNo }}</td>
            <td data-testid="log-receiver">{{ pkg.receiverSnapshot }}</td>
            <td>{{ pkg.receiverCurrent }}</td>
            <td>
              <span v-for="vid in pkg.visitIds" :key="vid" class="tag">{{ shortLabel(vid) }}</span>
            </td>
            <td :data-testid="`log-sent-${pkg.id}`">{{ pkg.sentAt ? '已发出 ' + pkg.sentAt : (pkg.voidedAt ? '未发出（已作废）' : '仅生成未发出') }}</td>
            <td>{{ completed(pkg) ? '已完成' : '未完成' }}</td>
            <td>{{ pkg.items.map((i) => i.status).join('、') }}</td>
            <td><span class="state-pill" :class="packageState(pkg).key">{{ packageState(pkg).text }}</span></td>
          </tr>
          <tr v-if="!state.packages.length"><td colspan="8" class="empty-state">暂无交付记录</td></tr>
        </tbody>
      </table>
    </section>

    <!-- 生成交付包弹窗 -->
    <div v-if="generateFor" class="modal-backdrop" data-testid="generate-modal">
      <form class="modal" @submit.prevent="confirmGenerate">
        <h3>生成定位交付包</h3>
        <p class="hint">接收人与定位范围将在生成时快照锁定；生成后再换人不会改写本包。</p>
        <label class="create-field">
          <span>披露说明</span>
          <input v-model="scopeNote" data-testid="scope-note" placeholder="例如：北坡两条经核对到访的定位凭据" />
        </label>
        <div class="page-actions">
          <button class="btn" type="button" @click="generateFor = ''">取消</button>
          <button class="btn primary" data-testid="confirm-generate" type="submit">确认生成</button>
        </div>
      </form>
    </div>

    <!-- 变更接收人弹窗 -->
    <div v-if="changeFor" class="modal-backdrop" data-testid="change-modal">
      <form class="modal" @submit.prevent="confirmChangeReceiver">
        <h3>变更接收人</h3>
        <p class="hint">
          已发出的文件仍可凭原交付记录签收；只生成未发出的文件会立即作废，不能再交给原接收人；
          原接收人此后不能再通过新下载取得北坡坐标。
        </p>
        <label class="create-field">
          <span>新接收人员</span>
          <input v-model="newReceiver" data-testid="new-receiver" list="receiver-options" required />
        </label>
        <div class="page-actions">
          <button class="btn" type="button" @click="changeFor = ''">取消</button>
          <button class="btn primary" data-testid="confirm-change" type="submit">确认换人</button>
        </div>
      </form>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'

import {
  changeDeliveryReceiver,
  createDeliveryRequest,
  downloadDeliveryPackage,
  generateDeliveryPackage,
  getDeliveryState,
  resendRejectedPackage,
  resetDeliveryWorkbench,
  returnDeliveryVisit,
  sendDeliveryPackage,
  signDeliveryVisit,
} from '@/api/delivery-service'
import { listRows } from '@/data/local-store'
import type { DeliveryPackage, DeliveryState, EntryRow } from '@/data/types'
import {
  hasRejected,
  isNorthSlope,
  isPackageCompleted,
  locationForVisit,
  visitLabel,
} from '@/domain/delivery'

const state = ref<DeliveryState>({ requests: [], packages: [], blocks: [] })
const visits = ref<EntryRow[]>([])
const locations = ref<EntryRow[]>([])
const message = ref('')
const messageOk = ref(true)

const form = ref<{ receiver: string; visitIds: number[] }>({ receiver: '', visitIds: [] })
const generateFor = ref('')
const scopeNote = ref('')
const changeFor = ref('')
const newReceiver = ref('')

const sentCount = computed(() => state.value.packages.filter((pkg) => pkg.sentAt).length)
const voidedCount = computed(() => state.value.packages.filter((pkg) => pkg.voidedAt).length)
const receiverNames = computed(() => [...new Set(state.value.requests.map((req) => req.receiver))])

function reload() {
  state.value = getDeliveryState()
  visits.value = listRows('visit')
  locations.value = listRows('location')
}

function notify(result: { ok: boolean; message: string }) {
  messageOk.value = result.ok
  message.value = result.message
  reload()
}

function isNorth(visit: EntryRow): boolean {
  return isNorthSlope(visit)
}

function isNorthById(visitId: number): boolean {
  const visit = visits.value.find((row) => Number(row.id) === Number(visitId))
  return visit ? isNorthSlope(visit) : false
}

function locationOf(visit: EntryRow): EntryRow | undefined {
  return locationForVisit({ visits: visits.value, locations: locations.value }, visit)
}

function labelOf(visitId: number): string {
  const visit = visits.value.find((row) => Number(row.id) === Number(visitId))
  return visit ? visitLabel(visit) : `到访#${visitId}`
}

function shortLabel(visitId: number): string {
  const visit = visits.value.find((row) => Number(row.id) === Number(visitId))
  return visit ? String(visit['登记编号']) : `#${visitId}`
}

function coordOf(locationId: number | null): string {
  if (locationId === null) {
    return '无挂接坐标'
  }
  const location = locations.value.find((row) => Number(row.id) === Number(locationId))
  return location ? String(location['经纬坐标']) : `定位#${locationId}`
}

function packagesOf(requestId: string): DeliveryPackage[] {
  return state.value.packages.filter((pkg) => pkg.requestId === requestId)
}

function packageState(pkg: DeliveryPackage): { key: string; text: string } {
  if (pkg.voidedAt) {
    return { key: 'aborted', text: '已作废（换人冲突）' }
  }
  if (!pkg.sentAt) {
    return { key: 'draft', text: '仅生成未发出' }
  }
  if (isPackageCompleted(pkg)) {
    return { key: 'done', text: '已发出·全部签收' }
  }
  if (hasRejected(pkg)) {
    return { key: 'partial', text: '已发出·有退回' }
  }
  return { key: 'sent', text: '已发出·待签收' }
}

function canReceive(pkg: DeliveryPackage): boolean {
  return Boolean(pkg.sentAt) && !pkg.voidedAt
}

function completed(pkg: DeliveryPackage): boolean {
  return isPackageCompleted(pkg)
}

function submitRequest() {
  notify(createDeliveryRequest(form.value.receiver, form.value.visitIds))
  if (messageOk.value) {
    form.value = { receiver: '', visitIds: [] }
  }
}

function openGenerate(requestId: string) {
  generateFor.value = requestId
  scopeNote.value = ''
}

function confirmGenerate() {
  const requestId = generateFor.value
  generateFor.value = ''
  notify(generateDeliveryPackage(requestId, scopeNote.value))
}

function openChangeReceiver(requestId: string) {
  changeFor.value = requestId
  newReceiver.value = ''
}

function confirmChangeReceiver() {
  const requestId = changeFor.value
  changeFor.value = ''
  notify(changeDeliveryReceiver(requestId, newReceiver.value))
}

function sendPkg(packageId: number) {
  notify(sendDeliveryPackage(packageId))
}

function downloadPkg(packageId: number) {
  notify(downloadDeliveryPackage(packageId))
}

function sign(packageId: number, visitId: number) {
  notify(signDeliveryVisit(packageId, visitId))
}

function returnOne(packageId: number, visitId: number) {
  const reason = window.prompt('退回原因（到访页退回）', '凭据与现场情况不符')
  notify(returnDeliveryVisit(packageId, visitId, reason ?? ''))
}

function resend(packageId: number) {
  notify(resendRejectedPackage(packageId))
}

function resetAll() {
  if (window.confirm('确认清空全部下载申请、交付包与阻断记录？')) {
    notify(resetDeliveryWorkbench())
  }
}

onMounted(reload)
</script>
