import '@testing-library/jest-dom/vitest'

// What jsdom lacks and the kit's parts measure with (2026-12-08): Radix places
// a tooltip or a popover with a ResizeObserver, and cmdk scrolls the active
// item into view. Tests that stub these themselves still do.
// A test in the node environment has no DOM at all.
if (typeof Element !== 'undefined' && !Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {}
if (!globalThis.ResizeObserver) {
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
}

class MemoryStorage implements Storage {
	private readonly values = new Map<string, string>()

	get length() {
		return this.values.size
	}

	clear() {
		this.values.clear()
	}

	getItem(key: string) {
		return this.values.get(key) ?? null
	}

	key(index: number) {
		return [...this.values.keys()][index] ?? null
	}

	removeItem(key: string) {
		this.values.delete(key)
	}

	setItem(key: string, value: string) {
		this.values.set(String(key), String(value))
	}
}

if (!globalThis.localStorage) {
	Object.defineProperty(globalThis, 'localStorage', {
		configurable: true,
		value: new MemoryStorage(),
	})
}

if (!globalThis.sessionStorage) {
	Object.defineProperty(globalThis, 'sessionStorage', {
		configurable: true,
		value: new MemoryStorage(),
	})
}
