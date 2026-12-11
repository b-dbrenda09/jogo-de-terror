/**
 * Runs temporary effects against the existing house. The system owns event
 * timing and lifecycle only; event callbacks own their specific visual or
 * environmental changes, so registering an event never rebuilds the map.
 *
 * Definitions may provide:
 *   duration: seconds for a timed effect (0 for a one-shot),
 *   cooldown: seconds before it may be triggered again,
 *   once: prevent further triggers for this game instance,
 *   anomaly: 'any' | 'present' | 'absent',
 *   condition(context, house): optional automatic activation condition,
 *   start/update/end(context, house[, progress/reason]): lifecycle callbacks.
 */
export class HouseDynamics {
  constructor(house) {
    this.house = house;
    this.events = new Map();
    this.active = new Map();
    this.disposed = false;
  }

  register(id, definition = {}) {
    if (this.disposed) throw new Error('HouseDynamics has been disposed.');
    if (typeof id !== 'string' || !id.trim() || this.events.has(id)) {
      throw new Error(`Invalid or duplicate house event: ${id}`);
    }
    if (definition.anomaly !== undefined && !['any', 'present', 'absent'].includes(definition.anomaly)) {
      throw new TypeError(`Invalid anomaly requirement for house event: ${id}`);
    }
    for (const key of ['duration', 'cooldown']) {
      if (definition[key] !== undefined && (!Number.isFinite(definition[key]) || definition[key] < 0)) {
        throw new TypeError(`House event ${id} has an invalid ${key}.`);
      }
    }
    if (definition.condition !== undefined && typeof definition.condition !== 'function') {
      throw new TypeError(`House event ${id} condition must be a function.`);
    }

    this.events.set(id, {
      id,
      duration: 0,
      once: false,
      cooldown: 0,
      condition: null,
      anomaly: 'any',
      ...definition,
      fired: false,
      cooldownRemaining: 0,
      conditionWasTrue: false,
    });
    return this;
  }

  trigger(id, context = {}) {
    if (this.disposed) return false;
    const event = this.events.get(id);
    if (!event || this.active.has(id) || event.cooldownRemaining > 0 || (event.once && event.fired)) return false;
    if (!this._matchesAnomaly(event, context) || !this._conditionMatches(event, context)) return false;

    const active = { event, elapsed: 0, context };
    this.active.set(id, active);
    event.fired = true;
    event.cooldownRemaining = event.cooldown;
    try {
      event.start?.(context, this.house);
      // A start callback may cancel or dispose this event synchronously.
      if (this.active.get(id) !== active) return true;
      if (event.duration === 0) {
        event.update?.(1, context, this.house);
        if (this.active.get(id) === active) this._finish(id, active, 'complete');
      }
    } catch (error) {
      if (this.active.get(id) === active) this._finish(id, active, 'error');
      throw error;
    }
    return true;
  }

  update(dt, context = {}) {
    if (this.disposed) return;
    if (!Number.isFinite(dt) || dt < 0) throw new TypeError('HouseDynamics.update requires a non-negative finite delta.');

    for (const event of this.events.values()) {
      event.cooldownRemaining = Math.max(0, event.cooldownRemaining - dt);
      if (!event.condition) continue;
      const matches = this._matchesAnomaly(event, context) && this._conditionMatches(event, context);
      // Automatic conditions activate on their rising edge, avoiding a zero
      // cooldown event firing on every frame while the condition stays true.
      if (matches && !event.conditionWasTrue && event.cooldownRemaining === 0 &&
          !this.active.has(event.id) && (!event.once || !event.fired)) {
        this.trigger(event.id, context);
      }
      event.conditionWasTrue = matches;
    }

    for (const [id, active] of [...this.active]) {
      if (this.active.get(id) !== active) continue;
      active.elapsed += dt;
      const progress = Math.min(1, active.elapsed / active.event.duration);
      try {
        active.event.update?.(progress, active.context, this.house);
        if (progress >= 1 && this.active.get(id) === active) this._finish(id, active, 'complete');
      } catch (error) {
        if (this.active.get(id) === active) this._finish(id, active, 'error');
        throw error;
      }
    }
  }

  cancel(id) {
    const active = this.active.get(id);
    if (!active) return false;
    this._finish(id, active, 'cancelled');
    return true;
  }

  _finish(id, active, reason) {
    if (this.active.get(id) !== active) return;
    this.active.delete(id);
    active.event.end?.(active.context, this.house, reason);
  }

  _conditionMatches(event, context) {
    return !event.condition || event.condition(context, this.house) === true;
  }

  _matchesAnomaly(event, context) {
    return event.anomaly === 'any' || event.anomaly === (context.anomalyPresent ? 'present' : 'absent');
  }

  dispose() {
    if (this.disposed) return;
    for (const id of [...this.active.keys()]) this.cancel(id);
    this.events.clear();
    this.disposed = true;
  }
}
