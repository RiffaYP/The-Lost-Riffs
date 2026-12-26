import { COLLECTIBLE_DEFS } from './collectibles.js'

// ---------------------------------------------------------------------------
// HUD + controls hint
// ---------------------------------------------------------------------------

/** Debug HUD: tiny speed/state readout (top-left). */
export function createHud() {
  const hud = document.createElement('div')
  hud.className =
    'panel fixed top-3 left-3 px-3 py-1.5 font-mono text-[12px] tracking-wide text-slate-300'
  document.body.appendChild(hud)
  return hud
}

/** Static on-screen controls reference (top-right). */
export function createControlsHint() {
  const hint = document.createElement('div')
  hint.className =
    'panel fixed top-3 right-3 px-4 py-2.5 text-[13px] leading-normal text-slate-300'
  const kbd =
    'inline-block min-w-[1.4em] rounded border border-slate-600 bg-slate-800 px-1.5 py-px text-center font-mono text-[11px] text-slate-100'
  hint.innerHTML = `
    <div class="flex justify-between gap-4"><span>Move</span><span><kbd class="${kbd}">W</kbd><kbd class="${kbd}">A</kbd><kbd class="${kbd}">S</kbd><kbd class="${kbd}">D</kbd></span></div>
    <div class="flex justify-between gap-4"><span>Sprint</span><span><kbd class="${kbd}">Shift</kbd></span></div>
    <div class="flex justify-between gap-4"><span>Jump</span><span><kbd class="${kbd}">Space</kbd></span></div>
    <div class="flex justify-between gap-4"><span>Interact</span><span><kbd class="${kbd}">E</kbd></span></div>
    <div class="flex justify-between gap-4"><span>Camera</span><span><kbd class="${kbd}">Mouse</kbd><kbd class="${kbd}">&larr;</kbd><kbd class="${kbd}">&rarr;</kbd></span></div>
    <div class="flex justify-between gap-4"><span>Pause</span><span><kbd class="${kbd}">Esc</kbd></span></div>
  `
  document.body.appendChild(hint)
  return hint
}

// ---------------------------------------------------------------------------
// Inventory UI (Tailwind overlay)
// ---------------------------------------------------------------------------
// Plain DOM instead of a framework: it's a handful of nodes and keeps the
// dependency surface at zero. All layout/styling is Tailwind utility classes.
// ---------------------------------------------------------------------------
export function createInventoryUI(total) {
  // --- Persistent counter (bottom-centre) ----------------------------------
  const root = document.createElement('div')
  root.className = 'panel fixed bottom-5 left-1/2 -translate-x-1/2 px-5 py-3'
  root.innerHTML = `
    <div class="flex items-center gap-3">
      <span class="text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-400">Gear Found</span>
      <span data-count class="inline-block font-mono text-lg font-bold text-amber-300 tabular-nums transition-transform duration-150">0 / ${total}</span>
    </div>
    <div class="mt-2 flex gap-1.5" data-chips></div>
  `
  document.body.appendChild(root)

  const countEl = root.querySelector('[data-count]')
  const chipsEl = root.querySelector('[data-chips]')

  // One chip per item; lights up when that gear is collected.
  // Creating them up-front means the UI doesn't shift size as items are found.
  const chips = new Map()
  for (const item of COLLECTIBLE_DEFS) {
    const chip = document.createElement('span')
    chip.className =
      'h-1.5 flex-1 rounded-full bg-slate-700 transition-colors duration-300'
    chip.title = item.label
    chipsEl.appendChild(chip)
    chips.set(item.id, chip)
  }

  // --- Pickup notifications (top-right, below the controls hint) -----------
  // Stacked in a flex column so multiple rapid pickups never overlap each
  // other; each note removes itself 2s after it appears.
  // `top-48` (192px) clears the controls hint, which is ~160px tall
  // (6 rows: Move/Sprint/Jump/Interact/Camera/Pause).
  const notifyWrap = document.createElement('div')
  notifyWrap.dataset.notifications = ''
  notifyWrap.className =
    'pointer-events-none fixed top-48 right-3 z-40 flex w-64 flex-col items-end gap-2'
  document.body.appendChild(notifyWrap)

  return {
    /** Updates the "Gear Found: n / total" text and lights up the chip. */
    setCollected(items) {
      const count = items.filter((i) => i.collected).length
      countEl.textContent = `${count} / ${total}`

      // Pop the counter so the change is noticeable.
      countEl.classList.add('scale-110')
      setTimeout(() => countEl.classList.remove('scale-110'), 150)

      for (const item of items) {
        const chip = chips.get(item.id)
        if (!chip || !item.collected) continue
        chip.classList.remove('bg-slate-700')
        chip.classList.add('bg-amber-300', 'shadow-[0_0_8px]', 'shadow-amber-300/70')
      }
    },

    /**
     * Adds a notification to the top-right stack and auto-removes it after
     * `durationMs` (default 2000ms) using a CSS animation.
     */
    notify(message, durationMs = 2000) {
      const note = document.createElement('div')
      note.textContent = message
      note.className =
        'panel w-full rounded-lg border border-amber-300/40 bg-slate-950/85 px-4 py-2 text-right text-sm font-semibold text-amber-200 shadow-lg shadow-black/30 backdrop-blur-md'
      // CSS animation handles fade-in, hold, and fade-out + removal.
      note.style.animation = `toast-in-out ${durationMs}ms ease-out forwards`
      notifyWrap.appendChild(note)

      // Clean up after animation completes.
      note.addEventListener('animationend', () => note.remove(), { once: true })
    },

    /** Back-compat alias: the old call sites used showToast(). */
    showToast(message, seconds = 2) {
      this.notify(message, seconds * 1000)
    },
  }
}

// ---------------------------------------------------------------------------
// Interaction UI: proximity prompt + dialogue box
// ---------------------------------------------------------------------------
export function createInteractionUI() {
  // --- Proximity prompt ("Press 'E' to interact") --------------------------
  // Positioned slightly BELOW the vertical centre so it sits in empty world
  // space, and guaranteed ABOVE the dialogue band (bottom-28, ~104px tall).
  // Starts hidden; toggled by setPromptVisible().
  const prompt = document.createElement('div')
  prompt.dataset.prompt = ''
  prompt.className =
    'panel fixed left-1/2 hidden -translate-x-1/2 items-center gap-2 rounded-full border border-white/15 bg-slate-950/80 px-4 py-2 text-sm text-slate-200 shadow-lg'
  // 52% keeps it just under the vertical centre while leaving clearance above
  // the bottom-of-screen dialogue/subtitle area.
  prompt.style.top = '52%'
  prompt.innerHTML = `<span>Press</span><kbd class="rounded border border-slate-500 bg-slate-800 px-2 py-0.5 font-mono text-xs text-white">E</kbd><span>to interact</span>`
  document.body.appendChild(prompt)

  // --- Dialogue box (bottom-centre, subtitle style) ------------------------
  // Sits ABOVE the inventory counter (bottom-5) so the two never collide:
  //   counter  ~ bottom-5   (h ~ 64px)
  //   dialogue ~ bottom-28  (subtitle position)
  const dialogue = document.createElement('div')
  dialogue.dataset.dialogue = ''
  dialogue.className =
    'panel fixed bottom-28 left-0 right-0 mx-auto hidden w-[min(720px,calc(100vw-2rem))] rounded-xl border border-white/15 bg-slate-950/92 p-5 shadow-2xl'
  dialogue.innerHTML = `
    <div class="mb-2 flex items-baseline gap-3">
      <span data-speaker class="text-lg font-bold text-amber-300"></span>
      <span data-role class="text-xs font-medium uppercase tracking-[0.15em] text-slate-400"></span>
      <span class="ml-auto text-[11px] text-slate-500">Esc / E to close</span>
    </div>
    <p data-line class="text-base leading-relaxed text-slate-100"></p>
  `
  document.body.appendChild(dialogue)

  const speakerEl = dialogue.querySelector('[data-speaker]')
  const roleEl = dialogue.querySelector('[data-role]')
  const lineEl = dialogue.querySelector('[data-line]')

  return {
    /** Show/hide the "Press E" prompt (space-reserving via flex/hidden). */
    setPromptVisible(visible) {
      prompt.classList.toggle('hidden', !visible)
      prompt.classList.toggle('flex', visible)
    },

    showDialogue(speaker, role, line) {
      speakerEl.textContent = speaker
      roleEl.textContent = role
      lineEl.textContent = line
      dialogue.classList.remove('hidden')
      dialogue.classList.add('block')
      // Respect reduced-motion preferences.
      if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        dialogue.animate(
          [
            { opacity: 0, transform: 'translate(-50%, 8px)' },
            { opacity: 1, transform: 'translate(-50%, 0)' },
          ],
          { duration: 180, easing: 'ease-out' },
        )
      }
    },

    hideDialogue() {
      dialogue.classList.add('hidden')
      dialogue.classList.remove('block')
    },

    isDialogueOpen() {
      return !dialogue.classList.contains('hidden')
    },
  }
}

// ---------------------------------------------------------------------------
// Game overlays: start screen, timer, pause menu, game over
// ---------------------------------------------------------------------------
const OVERLAY_BASE =
  'fixed inset-0 z-50 flex flex-col items-center justify-center bg-slate-950/80 backdrop-blur-sm text-center transition-opacity duration-200'

/** Full-screen "click to start" gate that also unlocks the AudioContext. */
export function createStartScreen(onStart) {
  const el = document.createElement('div')
  el.className = OVERLAY_BASE
  el.innerHTML = `
    <h1 class="mb-2 bg-gradient-to-r from-amber-300 via-orange-400 to-pink-400 bg-clip-text text-5xl font-black tracking-tight text-transparent sm:text-6xl">
      THE LOST RIFFS
    </h1>
    <p class="mb-1 max-w-md text-sm leading-relaxed text-slate-300">
      Collect all 4 pieces of gear and reach the stage before the clock runs out.
    </p>
    <p class="mb-8 font-mono text-xs uppercase tracking-[0.2em] text-slate-500">
      15 minutes &middot; WASD to move &middot; Shift to sprint &middot; Space to jump &middot; E to interact
    </p>
    <button data-start
      class="rounded-full bg-amber-400 px-10 py-3.5 text-lg font-bold text-slate-950 shadow-lg shadow-amber-500/30 transition hover:scale-105 hover:bg-amber-300 focus:outline-none focus:ring-4 focus:ring-amber-300/40">
      Start
    </button>
    <p data-audio-note class="mt-4 h-4 text-xs text-slate-500"></p>
  `
  document.body.appendChild(el)
  const btn = el.querySelector('[data-start]')
  const note = el.querySelector('[data-audio-note]')

  btn.addEventListener('click', () => onStart(note))

  return {
    el,
    hide() {
      el.classList.add('opacity-0', 'pointer-events-none')
      // Fully remove after the fade so it can't swallow clicks.
      setTimeout(() => el.classList.add('hidden'), 220)
    },
    setNote(text) {
      note.textContent = text
    },
  }
}

/** Countdown clock (top-centre). Turns red as time runs low. */
export function createTimerUI(totalSeconds) {
  const el = document.createElement('div')
  el.dataset.timer = '' // stable hook for tests / external tooling
  el.className =
    'panel fixed top-3 left-1/2 -translate-x-1/2 px-4 py-1.5 text-center font-mono text-xl font-bold tabular-nums text-slate-100'
  document.body.appendChild(el)

  let lastRendered = -1

  return {
    el,
    /** `remaining` is in seconds. */
    render(remaining) {
      const secs = Math.max(0, Math.ceil(remaining))
      if (secs === lastRendered) return // avoid needless DOM writes
      lastRendered = secs

      const m = String(Math.floor(secs / 60)).padStart(2, '0')
      const s = String(secs % 60).padStart(2, '0')
      el.textContent = `${m}:${s}`

      const low = secs <= 60
      el.classList.toggle('text-red-400', low)
      el.classList.toggle('text-slate-100', !low)
      el.classList.toggle('animate-pulse', secs <= 30 && secs > 0)
    },
  }
}

/** Pause menu: resume + restart. */
export function createPauseMenu({ onResume, onRestart }) {
  const el = document.createElement('div')
  el.className = `${OVERLAY_BASE} hidden`
  el.innerHTML = `
    <h2 class="mb-8 text-4xl font-black tracking-tight text-white">PAUSED</h2>
    <div class="flex flex-col gap-3">
      <button data-resume
        class="w-64 rounded-full bg-amber-400 px-8 py-3 text-base font-bold text-slate-950 transition hover:bg-amber-300 focus:outline-none focus:ring-4 focus:ring-amber-300/40">
        Resume
      </button>
      <button data-restart
        class="w-64 rounded-full border border-slate-600 px-8 py-3 text-base font-semibold text-slate-200 transition hover:border-slate-400 hover:bg-slate-800 focus:outline-none">
        Restart
      </button>
    </div>
    <p class="mt-8 font-mono text-xs uppercase tracking-[0.2em] text-slate-500">Esc or P to resume</p>
  `
  document.body.appendChild(el)

  el.querySelector('[data-resume]').addEventListener('click', onResume)
  el.querySelector('[data-restart]').addEventListener('click', onRestart)

  return {
    el,
    show() {
      el.classList.remove('hidden')
    },
    hide() {
      el.classList.add('hidden')
    },
    isOpen: () => !el.classList.contains('hidden'),
  }
}

/** Game-over screen with a restart action. */
export function createGameOverScreen({ onRestart }) {
  const el = document.createElement('div')
  el.className = `${OVERLAY_BASE} hidden`
  el.innerHTML = `
    <h2 class="mb-2 text-5xl font-black tracking-tight text-red-500 drop-shadow-[0_0_20px_rgba(239,68,68,0.5)] sm:text-6xl">
      GAME OVER
    </h2>
    <p class="mb-8 text-lg font-semibold text-slate-200">Missed the gig!</p>
    <button data-restart
      class="rounded-full bg-amber-400 px-10 py-3.5 text-lg font-bold text-slate-950 shadow-lg shadow-amber-500/30 transition hover:scale-105 hover:bg-amber-300 focus:outline-none focus:ring-4 focus:ring-amber-300/40">
      Restart
    </button>
  `
  document.body.appendChild(el)

  el.querySelector('[data-restart]').addEventListener('click', onRestart)

  return {
    el,
    show() {
      el.classList.remove('hidden')
    },
    hide() {
      el.classList.add('hidden')
    },
    isOpen: () => !el.classList.contains('hidden'),
  }
}

/** Victory screen — shown when the player reaches the stage with all the gear. */
export function createWinScreen({ onRestart }) {
  const el = document.createElement('div')
  el.className = `${OVERLAY_BASE} hidden`
  el.dataset.winScreen = ''
  el.innerHTML = `
    <h2 class="mb-2 bg-gradient-to-r from-amber-300 via-yellow-200 to-orange-400 bg-clip-text text-5xl font-black tracking-tight text-transparent drop-shadow-[0_0_24px_rgba(251,191,36,0.45)] sm:text-6xl">
      YOU WIN
    </h2>
    <p class="mb-8 text-2xl font-extrabold uppercase tracking-[0.18em] text-amber-200">
      Let's rock!
    </p>
    <button data-restart
      class="rounded-full bg-amber-400 px-10 py-3.5 text-lg font-bold text-slate-950 shadow-lg shadow-amber-500/30 transition hover:scale-105 hover:bg-amber-300 focus:outline-none focus:ring-4 focus:ring-amber-300/40">
      Play again
    </button>
  `
  document.body.appendChild(el)

  el.querySelector('[data-restart]').addEventListener('click', onRestart)

  return {
    el,
    show() {
      el.classList.remove('hidden')
    },
    hide() {
      el.classList.add('hidden')
    },
    isOpen: () => !el.classList.contains('hidden'),
  }
}
