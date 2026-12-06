import { getLocale } from './lib-i18n.ts';

/** Read static UI label collections in the current language, not the import-time language. */
export function liveLabels<T extends object>(factory: () => T): T {
  let locale = getLocale();
  let value = factory();
  const read = () => {
    if (locale !== getLocale()) { locale = getLocale(); value = factory(); }
    return value;
  };
  return new Proxy(value, {
    get(_target, key) {
      const current = read();
      const value = Reflect.get(current, key);
      return typeof value === 'function' ? value.bind(current) : value;
    },
    ownKeys() { return Reflect.ownKeys(read()); },
    getOwnPropertyDescriptor(_target, key) { return Object.getOwnPropertyDescriptor(read(), key); },
  });
}
