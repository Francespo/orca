import { describe, expect, it, vi } from 'vitest'
import { normalizeSourceControlAiSettings } from '../../source-control/ai/settings/source-control-ai-settings'
import {
  armDictationCleanupWatchdog,
  dictationCleanupTimeoutMs,
  dictationCleanupUsesCustomCommand,
  isDictationCleanupQuotaFailure,
  resolveDictationCleanupAgent
} from './dictation-cleanup'

function settingsWith(
  dictationCleanup: { agentId?: 'claude' | 'custom' | null } | undefined,
  customAgentCommand = 'ollama run llama3.1 {prompt}'
) {
  return {
    defaultTuiAgent: 'claude' as const,
    sourceControlAi: {
      ...normalizeSourceControlAiSettings(undefined),
      agentId: 'custom' as const,
      customAgentCommand,
      ...(dictationCleanup ? { actions: { dictationCleanup } } : {})
    }
  }
}

describe('dictationCleanupUsesCustomCommand', () => {
  it('follows the global Custom command when cleanup has no agent of its own', () => {
    expect(dictationCleanupUsesCustomCommand(settingsWith(undefined))).toBe(true)
    expect(resolveDictationCleanupAgent(settingsWith(undefined))).toBe('custom')
  })

  it('stays on Custom command while the command is still empty', () => {
    const settings = settingsWith({ agentId: 'custom' }, '')
    expect(dictationCleanupUsesCustomCommand(settings)).toBe(true)
    expect(resolveDictationCleanupAgent(settings)).toBeNull()
  })

  it('treats an explicit default agent as not the Custom command, like the resolver', () => {
    const settings = settingsWith({ agentId: null })
    expect(dictationCleanupUsesCustomCommand(settings)).toBe(false)
    expect(resolveDictationCleanupAgent(settings)).toBe('claude')
  })

  it('is false when cleanup picks a TUI agent', () => {
    expect(dictationCleanupUsesCustomCommand(settingsWith({ agentId: 'claude' }))).toBe(false)
  })
})

describe('dictationCleanupTimeoutMs', () => {
  it('gives short text the cold-start base plus a little per word', () => {
    expect(dictationCleanupTimeoutMs('hello world')).toBe(15_120)
    expect(dictationCleanupTimeoutMs('   ')).toBe(15_000)
  })

  it('grows with the dictated length', () => {
    expect(dictationCleanupTimeoutMs('word '.repeat(100).trim())).toBe(21_000)
    expect(dictationCleanupTimeoutMs('word '.repeat(500).trim())).toBe(45_000)
  })

  it('never exceeds the cap under the inner generation budget', () => {
    expect(dictationCleanupTimeoutMs('word '.repeat(5_000).trim())).toBe(55_000)
  })
})

describe('isDictationCleanupQuotaFailure', () => {
  it('recognizes agent-worded usage limits', () => {
    expect(
      isDictationCleanupQuotaFailure(
        'insufficient_quota: You exceeded your current quota, please check your plan'
      )
    ).toBe(true)
    expect(isDictationCleanupQuotaFailure('RESOURCE_EXHAUSTED (429)')).toBe(true)
    expect(isDictationCleanupQuotaFailure('rate_limit_error: too many requests')).toBe(true)
    expect(isDictationCleanupQuotaFailure('You have exhausted your capacity on this account')).toBe(
      true
    )
  })

  it('checks the agent detail when the reason stays generic', () => {
    expect(
      isDictationCleanupQuotaFailure(
        'CLI command failed with code 1.',
        'Usage limit reached, resets at 9am'
      )
    ).toBe(true)
  })

  it('leaves setup and timeout failures alone', () => {
    expect(isDictationCleanupQuotaFailure('claude not found on PATH. Install Claude Code.')).toBe(
      false
    )
    expect(isDictationCleanupQuotaFailure('Generation timed out after 60s.')).toBe(false)
    expect(isDictationCleanupQuotaFailure('', '')).toBe(false)
  })
})

describe('armDictationCleanupWatchdog', () => {
  it('times out after the idle window when nothing progresses', () => {
    vi.useFakeTimers()
    try {
      const onTimeout = vi.fn()
      const watchdog = armDictationCleanupWatchdog({ idleMs: 1_000, maxMs: 10_000, onTimeout })
      vi.advanceTimersByTime(999)
      expect(onTimeout).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1)
      expect(onTimeout).toHaveBeenCalledTimes(1)
      watchdog.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('slides the deadline on progress but never past the absolute cap', () => {
    vi.useFakeTimers()
    try {
      const onTimeout = vi.fn()
      const watchdog = armDictationCleanupWatchdog({ idleMs: 1_000, maxMs: 5_000, onTimeout })
      for (let i = 0; i < 5; i++) {
        vi.advanceTimersByTime(900)
        watchdog.progress()
      }
      vi.advanceTimersByTime(499)
      expect(onTimeout).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1)
      expect(onTimeout).toHaveBeenCalledTimes(1)
      watchdog.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('dispose disarms the watchdog', () => {
    vi.useFakeTimers()
    try {
      const onTimeout = vi.fn()
      const watchdog = armDictationCleanupWatchdog({ idleMs: 1_000, maxMs: 10_000, onTimeout })
      watchdog.dispose()
      watchdog.progress()
      vi.advanceTimersByTime(60_000)
      expect(onTimeout).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })
})
