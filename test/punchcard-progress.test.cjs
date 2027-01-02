'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { BrowserPunchCards } = require('../dist/rewards/browser/actions/BrowserPunchCards.js')

const offerId = 'Jan_punchcard'
const step = (title, disabled) => ({
    offerId: null,
    title,
    description: '',
    destination: `https://cn.bing.com/search?q=${title}`,
    controlName: title,
    role: 'link',
    disabled,
    complete: false
})

// 中文页面：进度文字读不到，做完的步骤直接从列表里消失。
function createQuest(accountSteps) {
    let reads = 0
    const results = []
    const clicks = []
    const noop = () => {}
    const bot = {
        isMobile: false,
        logger: { debug: noop, info: noop, warn: noop, event: noop },
        signal: { throwIfAborted: noop },
        config: { autoClaimPunchcardRewards: false, taskDelay: { min: 0, max: 0 } },
        accountState: { taskReadyAt: new Map() },
        userData: { currentPoints: 100 },
        utils: { wait: async () => {}, randomDelay: () => 0 },
        attemptedPunchcardChildren: new Set(),
        recordActivity: (_activity, result) => results.push(result),
        rewards: {
            getDashboardData: async () => {
                const completedSteps = accountSteps(clicks.length)
                if (completedSteps === null) throw new Error('offline')
                const parentPromotion = { offerId, title: 'Jan', completedSteps, totalSteps: 5, pointProgressMax: 0 }
                return {
                    dashboard: {
                        userStatus: { availablePoints: 100 },
                        morePromotions: [],
                        punchCards: [{ parentPromotion, childPromotions: [] }],
                        streakBonusPromotions: []
                    }
                }
            },
            getTaskData: async () => {
                throw new Error('unavailable')
            }
        }
    }
    const quest = new BrowserPunchCards(bot)
    quest.readQuest = async () => {
        reads++
        const steps = clicks.length ? [step('b', true)] : [step('a', false), step('b', true)]
        return { steps, completed: null, total: null }
    }
    quest.navigator = {
        uniqueVisible: async () => ({}),
        click: async () => {
            clicks.push('a')
            return { activityReport: null, close: async () => {} }
        }
    }
    const page = { locator: () => ({ getByRole: () => ({}) }) }
    return { run: () => quest.solveChildren(page, { offerId }), results, clicks, reads: () => reads }
}

test('页面读不到进度时，账户步数增加即确认完成', async () => {
    const quest = createQuest(clicks => 1 + clicks)
    await quest.run()
    assert.equal(quest.results.length, 1)
    assert.equal(quest.results[0].status, 'confirmed')
    assert.equal(quest.clicks.length, 1)
    assert.equal(quest.reads(), 2)
})

test('账户步数没有增加时仍算未完成，且不重复点击', async () => {
    const quest = createQuest(() => 1)
    await quest.run()
    assert.equal(quest.results[0].status, 'unconfirmed')
    assert.equal(quest.clicks.length, 1)
})

test('账户接口不可用时不会误报完成', async () => {
    const quest = createQuest(() => null)
    await quest.run()
    assert.equal(quest.results[0].status, 'unconfirmed')
    assert.equal(quest.clicks.length, 1)
})
