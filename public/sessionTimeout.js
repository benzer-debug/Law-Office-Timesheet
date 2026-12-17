/**
 * Session Timeout Management
 * Automatically logs out users after inactivity (default 15 minutes)
 * with cross-tab activity synchronization via localStorage.
 */

const ACTIVITY_STORAGE_KEY = 'repol_session_last_activity';

class SessionTimeoutManager {
  constructor(inactivityMinutes = 15) {
    const safeMinutes = Number.isFinite(Number(inactivityMinutes)) && Number(inactivityMinutes) > 0
      ? Number(inactivityMinutes)
      : 15;
    this.inactivityMinutes = safeMinutes;
    this.inactivityMillis = safeMinutes * 60 * 1000;
    this.warningLeadMillis = Math.min(30000, Math.floor(this.inactivityMillis / 2));
    this.inactivityTimeout = null;
    this.warningTimeout = null;
    this.warningShownAt = null;
    this.isActive = true;
    this.lastBroadcastAt = 0;
    this.lastActivityResetAt = 0;
    this.events = ['mousedown', 'keydown', 'scroll', 'touchstart', 'click'];
    this.passiveEvents = new Set(['scroll', 'touchstart']);
    this.boundActivityHandler = this.handleUserActivity.bind(this);
    this.boundStorageHandler = this.handleStorageSync.bind(this);
  }

  /**
   * Handle user activity events (throttled so scroll/click never thrash main thread)
   * Ignore interactions inside warning modal so button actions are not interrupted
   */
  handleUserActivity(event) {
    const now = Date.now();
    if (!this.warningShownAt && now - this.lastActivityResetAt < 1000) {
      return;
    }
    if (this.shouldIgnoreActivity(event)) {
      return;
    }
    this.lastActivityResetAt = now;
    this.resetTimer(true);
  }

  /**
   * Synchronize activity across open tabs (index.html, daily.html, profile.html)
   */
  handleStorageSync(event) {
    if (event && event.key === ACTIVITY_STORAGE_KEY && event.newValue) {
      this.resetTimer(false);
    }
  }

  /**
   * Check if activity should be ignored
   */
  shouldIgnoreActivity(event) {
    if (typeof document === 'undefined') {
      return false;
    }
    const warningEl = document.getElementById('inactivityWarningModal');
    if (!warningEl || warningEl.style.display === 'none') {
      return false;
    }

    const target = event && event.target;
    return !!(target && warningEl.contains(target));
  }

  /**
   * Broadcast activity timestamp to sibling tabs (throttled to 1s)
   */
  broadcastActivity() {
    const now = Date.now();
    if (now - this.lastBroadcastAt < 1000) {
      return;
    }
    this.lastBroadcastAt = now;
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(ACTIVITY_STORAGE_KEY, String(now));
      }
    } catch {
      // Ignore storage quota / private-mode errors
    }
  }

  /**
   * Initialize session timeout tracking
   * @param {Function} logoutCallback - Function to call when logging out
   * @param {Function} warningCallback - Optional function to call before logout
   */
  init(logoutCallback, warningCallback = null) {
    this.logoutCallback = logoutCallback;
    this.warningCallback = warningCallback;

    if (typeof document !== 'undefined') {
      this.events.forEach((event) => {
        const opts = this.passiveEvents.has(event)
          ? { capture: true, passive: true }
          : true;
        document.addEventListener(event, this.boundActivityHandler, opts);
      });
    }

    if (typeof window !== 'undefined') {
      window.addEventListener('storage', this.boundStorageHandler);
    }

    this.resetTimer(true);
    console.warn(`Session timeout active: ${this.inactivityMinutes} minutes of inactivity`);
  }

  /**
   * Reset the inactivity timer
   * @param {boolean} [broadcast=true]
   */
  resetTimer(broadcast = true) {
    if (this.inactivityTimeout) {
      clearTimeout(this.inactivityTimeout);
    }
    if (this.warningTimeout) {
      clearTimeout(this.warningTimeout);
    }

    this.isActive = true;
    this.warningShownAt = null;
    this.dismissWarning();

    if (broadcast) {
      this.broadcastActivity();
    }

    if (this.warningCallback) {
      this.warningTimeout = setTimeout(() => {
        this.showWarning();
      }, Math.max(0, this.inactivityMillis - this.warningLeadMillis));
    }

    this.inactivityTimeout = setTimeout(() => {
      this.logout();
    }, this.inactivityMillis);
  }

  showWarning() {
    this.warningShownAt = Date.now();
    if (this.warningCallback) {
      this.warningCallback();
    }
  }

  dismissWarning() {
    if (typeof document === 'undefined') {
      return;
    }
    const warningEl = document.getElementById('inactivityWarningModal');
    if (warningEl && warningEl.style.display !== 'none') {
      warningEl.style.display = 'none';
    }
  }

  logout() {
    this.isActive = false;
    if (this.logoutCallback) {
      this.logoutCallback();
    }
  }

  destroy() {
    if (this.inactivityTimeout) {
      clearTimeout(this.inactivityTimeout);
    }
    if (this.warningTimeout) {
      clearTimeout(this.warningTimeout);
    }
    if (typeof document !== 'undefined') {
      this.events.forEach((event) => {
        document.removeEventListener(event, this.boundActivityHandler, true);
      });
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('storage', this.boundStorageHandler);
    }
  }
}

if (typeof window !== 'undefined') {
  window.SessionTimeoutManager = SessionTimeoutManager;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = SessionTimeoutManager;
}
