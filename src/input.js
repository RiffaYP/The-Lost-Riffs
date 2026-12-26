// ---------------------------------------------------------------------------
// Input: keyboard state tracker
// ---------------------------------------------------------------------------
export function createInput() {
  const state = {
    forward: false,
    backward: false,
    left: false,
    right: false,
    sprint: false,
    jumpPressed: false, // "pressed this frame" — consumed by the controller
    interactPressed: false, // "pressed this frame" — consumed by interaction
    pausePressed: false, // "pressed this frame" — consumed by the game state
    // Camera orbit input (keyboard fallback for users without a mouse).
    cameraLeft: false,
    cameraRight: false,
  }

  const keyMap = {
    KeyW: 'forward',
    ArrowUp: 'forward',
    KeyS: 'backward',
    ArrowDown: 'backward',
    KeyA: 'left',
    KeyD: 'right',
    // NOTE: ArrowLeft/ArrowRight are NOT strafe keys. They rotate the camera,
    // which in turn steers movement because WASD is camera-relative.
  }

  function onKeyDown(event) {
    if (event.code in keyMap) {
      state[keyMap[event.code]] = true
      event.preventDefault()
    }
    if (event.code === 'ArrowLeft') {
      state.cameraLeft = true
      event.preventDefault()
    }
    if (event.code === 'ArrowRight') {
      state.cameraRight = true
      event.preventDefault()
    }
    if (event.code === 'ShiftLeft' || event.code === 'ShiftRight') {
      state.sprint = true
    }
    if (event.code === 'Space') {
      // Prevent the page from scrolling when jumping.
      if (!event.repeat) state.jumpPressed = true
      event.preventDefault()
    }
    if (event.code === 'KeyE') {
      if (!event.repeat) state.interactPressed = true
    }
    // Esc or P toggles pause. We read this outside the movement keys so it
    // still works while paused (when movement input is ignored).
    if (event.code === 'Escape' || event.code === 'KeyP') {
      if (!event.repeat) state.pausePressed = true
    }
  }

  function onKeyUp(event) {
    if (event.code in keyMap) {
      state[keyMap[event.code]] = false
    }
    if (event.code === 'ArrowLeft') state.cameraLeft = false
    if (event.code === 'ArrowRight') state.cameraRight = false
    if (event.code === 'ShiftLeft' || event.code === 'ShiftRight') {
      state.sprint = false
    }
  }

  // Reset all keys if the window loses focus (avoids "stuck" movement).
  function onBlur() {
    for (const key of Object.keys(state)) state[key] = false
  }

  window.addEventListener('keydown', onKeyDown)
  window.addEventListener('keyup', onKeyUp)
  window.addEventListener('blur', onBlur)

  return {
    state,
    /** Returns true once per press, then clears the flag. */
    consumeJump() {
      if (!state.jumpPressed) return false
      state.jumpPressed = false
      return true
    },
    /** Returns true once per E press, then clears the flag. */
    consumeInteract() {
      if (!state.interactPressed) return false
      state.interactPressed = false
      return true
    },
    /** Returns true once per Esc/P press, then clears the flag. */
    consumePause() {
      if (!state.pausePressed) return false
      state.pausePressed = false
      return true
    },
    /** Clears all movement so the player stops dead when unpausing/menus. */
    clearMovement() {
      state.forward = false
      state.backward = false
      state.left = false
      state.right = false
      state.sprint = false
      state.cameraLeft = false
      state.cameraRight = false
    },
    dispose() {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
    },
  }
}
