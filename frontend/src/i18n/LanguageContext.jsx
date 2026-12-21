import React, { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react';
import { translations } from './translations';

const LanguageContext = createContext();

export function LanguageProvider({ children }) {
  const [lang, setLang] = useState(() => {
    return localStorage.getItem('icanscan_lang') || 'es';
  });

  useEffect(() => {
    localStorage.setItem('icanscan_lang', lang);
  }, [lang]);

  const toggleLang = useCallback(() => {
    setLang((prev) => (prev === 'es' ? 'en' : 'es'));
  }, []);

  const t = useCallback((path, replacements) => {
    const keys = path.split('.');
    let current = translations[lang] || translations.es;
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      if (current && current[key] !== undefined) {
        current = current[key];
      } else {
        let fallback = translations.es;
        for (let j = 0; j < keys.length; j++) {
          const fKey = keys[j];
          if (fallback && fallback[fKey] !== undefined) {
            fallback = fallback[fKey];
          } else {
            return path;
          }
        }
        current = fallback;
        break;
      }
    }

    if (typeof current !== 'string') return path;
    if (!replacements) return current;

    let result = current;
    const repKeys = Object.keys(replacements);
    for (let i = 0; i < repKeys.length; i++) {
      const key = repKeys[i];
      result = result.replaceAll(`{${key}}`, String(replacements[key]));
    }
    return result;
  }, [lang]);

  const contextValue = useMemo(() => ({ lang, setLang, toggleLang, t }), [lang, toggleLang, t]);

  return (
    <LanguageContext.Provider value={contextValue}>
      {children}
    </LanguageContext.Provider>
  );
}

export function useLanguage() {
  return useContext(LanguageContext);
}
