(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.TintaNLP = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MODES = [
    {
      id: 'clean',
      name: 'Limpio',
      short: 'Natural y sin muletillas',
      desc: 'Quita muletillas (eh, este, o sea…), corrige tildes, ¿? y ¡!, y respeta tus palabras.',
      sampleIn: 'eh bueno pues nada, dile a María que mañana quedamos a las 5, perdón a las 6',
      sampleOut: 'Dile a María que mañana quedamos a las 6.',
      bigModel: false,
      prompt: 'Limpia y corrige este texto dictado por voz. Elimina muletillas (eh, em, este, o sea, bueno, en plan, um, uh), repeticiones y falsos comienzos. Corrige puntuación, mayúsculas, tildes y signos de apertura (¿ ¡). Conserva el vocabulario, tono y significado del hablante.',
    },
    {
      id: 'email',
      name: 'Correo',
      short: 'Claro, cercano y profesional',
      desc: 'Convierte tu dictado en un correo bien estructurado en párrafos cortos, sin sonar robótico.',
      sampleIn: 'hola carlos eh te escribo para ver si pudiste revisar el presupuesto del proyecto nuevo y si te va bien reunirnos el jueves',
      sampleOut: 'Hola Carlos:\n\nTe escribo para saber si has podido revisar el presupuesto del nuevo proyecto y si te viene bien que nos reunamos el jueves.',
      bigModel: true,
      prompt: 'Transforma este dictado en el cuerpo de un correo electrónico profesional, cercano y natural en párrafos cortos. Mantén todos los datos, fechas y peticiones. No inventes asunto, nombres ni firma que no se hayan dictado.',
    },
    {
      id: 'chat',
      name: 'Chat',
      short: 'Breve para WhatsApp o Slack',
      desc: 'Directo, natural y relajado para WhatsApp, Telegram, Discord o Slack.',
      sampleIn: 'oye tío que al final voy diez minutos tarde porque hay muchísimo tráfico en la ronda',
      sampleOut: 'Oye, al final voy 10 min tarde porque hay muchísimo tráfico en la ronda.',
      bigModel: false,
      prompt: 'Convierte este dictado en un mensaje corto, natural y directo para WhatsApp, Telegram o Slack. Sin saludos ni despedidas artificiales. Mantén todo lo importante en pocas palabras.',
    },
    {
      id: 'prompt',
      name: 'Prompt IA',
      short: 'Estructurado para coding e IA',
      desc: 'Organiza requisitos, rutas y nombres técnicos para Claude, Gemini, Cursor o ChatGPT.',
      sampleIn: 'revisa src/auth.js porque falla el refresh del token cuando expira y añádele un test unitario sin cambiar la api pública',
      sampleOut: 'Revisa `src/auth.js`: el refresco del token falla al expirar.\n\n1. Identifica y corrige la causa raíz.\n2. Añade un test unitario para este caso.\n3. No modifiques la API pública.',
      bigModel: false,
      prompt: 'Convierte este dictado en un prompt claro y estructurado para un asistente de programación o IA. Conserva exactamente nombres de archivos, rutas, comandos, variables y términos técnicos (usa backticks si ayuda). Usa párrafos cortos o una lista numerada cuando facilite la lectura. No inventes requisitos nuevos.',
    },
    {
      id: 'notes',
      name: 'Apuntes',
      short: 'Viñetas escaneables',
      desc: 'Resume en puntos claros con datos, cifras y tareas pendientes listos para pegar.',
      sampleIn: 'reunión de producto uno lanzar beta el viernes dos arreglar exportación pdf tres preguntar a diseño por el icono',
      sampleOut: '- Lanzar la beta el viernes.\n- Arreglar la exportación a PDF.\n- Consultar a diseño por el icono.',
      bigModel: false,
      prompt: 'Convierte este dictado en apuntes concisos con viñetas "- ". Conserva todos los hechos, cifras, nombres, fechas y tareas pendientes.',
    },
    {
      id: 'formal',
      name: 'Formal',
      short: 'Registro cuidado de usted',
      desc: 'Redacción impecable en tratamiento de usted para clientes, informes o administración.',
      sampleIn: 'buenos días les mando la factura de diciembre y cualquier duda me dicen vale',
      sampleOut: 'Buenos días:\n\nLes remito la factura correspondiente al mes de diciembre. Quedo a su disposición para cualquier consulta.',
      bigModel: true,
      prompt: 'Reescribe este dictado en un registro formal, claro y educado utilizando tratamiento de usted. Mantén toda la información y las peticiones sin inventar datos, firmas ni asuntos.',
    },
    {
      id: 'custom',
      name: 'Personalizado',
      short: 'Tus propias instrucciones',
      desc: 'Aplica exactamente el estilo que definas en el cuadro inferior.',
      sampleIn: 'dictado libre según tus reglas',
      sampleOut: 'Salida moldeada por tu prompt personalizado.',
      bigModel: true,
      prompt: '',
    },
    {
      id: 'raw',
      name: 'Literal',
      short: 'Sin IA, tal cual se oye',
      desc: 'Solo aplica comandos de voz, diccionario y atajos de texto. Latencia mínima.',
      sampleIn: 'hola mundo nueva línea prueba uno dos tres',
      sampleOut: 'hola mundo\nprueba uno dos tres',
      bigModel: false,
      prompt: '',
    },
  ];

  const DEFAULT_DICT = [
    { from: 'claude code', to: 'Claude Code', caseSensitive: false },
    { from: 'ene ocho ene', to: 'n8n', caseSensitive: false },
    { from: 'n eight n', to: 'n8n', caseSensitive: false },
    { from: 'githab', to: 'GitHub', caseSensitive: false },
    { from: 'guihub', to: 'GitHub', caseSensitive: false },
    { from: 'chat gpt', to: 'ChatGPT', caseSensitive: false },
    { from: 'open ai', to: 'OpenAI', caseSensitive: false },
    { from: 'whisper', to: 'Whisper', caseSensitive: false },
    { from: 'appimage', to: 'AppImage', caseSensitive: false },
    { from: 'way land', to: 'Wayland', caseSensitive: false },
    { from: 'type script', to: 'TypeScript', caseSensitive: false },
    { from: 'java script', to: 'JavaScript', caseSensitive: false },
  ];

  const DEFAULT_SNIPS = [
    { trigger: 'mi calendario', text: 'Puedes reservar un hueco cuando mejor te venga aquí: https://cal.com/tu-usuario' },
    { trigger: 'fecha de hoy', text: '{{fecha}}' },
    { trigger: 'mi despedida', text: 'Un saludo,\n' },
  ];

  function escapeRegExp(s) {
    return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  // Unicode-safe word boundary (works properly with á, é, í, ó, ú, ñ, ü, ç)
  function unicodeWordRegex(phrase, flags) {
    const clean = String(phrase).trim();
    if (!clean) return null;
    const f = flags.includes('u') ? flags : flags + 'u';
    const esc = escapeRegExp(clean);
    const startsWord = /^[\p{L}\p{N}_]/u.test(clean);
    const endsWord = /[\p{L}\p{N}_]$/u.test(clean);
    const left = startsWord ? '(?<![\\p{L}\\p{N}_])' : '';
    const right = endsWord ? '(?![\\p{L}\\p{N}_])' : '';
    return new RegExp(left + esc + right, f);
  }

  function normalizeSearch(s) {
    return String(s || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
  }

  function countWords(s) {
    const m = String(s || '').trim().match(/[\p{L}\p{N}'’]+(?:[-/][\p{L}\p{N}'’]+)*/gu);
    return m ? m.length : 0;
  }

  function formatSpanishDate(date = new Date()) {
    try {
      return new Intl.DateTimeFormat('es-ES', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      }).format(date);
    } catch {
      return date.toISOString().slice(0, 10);
    }
  }

  function formatSpanishShortDate(date = new Date()) {
    try {
      return new Intl.DateTimeFormat('es-ES', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
      }).format(date);
    } catch {
      return date.toISOString().slice(0, 10);
    }
  }

  function formatSpanishTime(date = new Date()) {
    try {
      return new Intl.DateTimeFormat('es-ES', {
        hour: '2-digit',
        minute: '2-digit',
      }).format(date);
    } catch {
      return date.toTimeString().slice(0, 5);
    }
  }

  function expandPlaceholders(text, ctx = {}) {
    const now = ctx.now instanceof Date ? ctx.now : new Date();
    return String(text || '')
      .replace(/\{\{\s*fecha\s*\}\}/gi, () => formatSpanishDate(now))
      .replace(/\{\{\s*fecha_corta\s*\}\}/gi, () => formatSpanishShortDate(now))
      .replace(/\{\{\s*hora\s*\}\}/gi, () => formatSpanishTime(now))
      .replace(/\{\{\s*portapapeles\s*\}\}/gi, () => String(ctx.clipboard || ''));
  }

  function applyDictionary(text, entries) {
    let s = String(text || '');
    if (!Array.isArray(entries) || !entries.length) return s;
    // Longest phrases first so multi-word terms win over sub-terms
    const sorted = [...entries]
      .filter(d => d && String(d.from || '').trim())
      .sort((a, b) => String(b.from).length - String(a.from).length);
    for (const d of sorted) {
      const re = unicodeWordRegex(d.from, d.caseSensitive ? 'gu' : 'giu');
      if (re) s = s.replace(re, () => String(d.to ?? ''));
    }
    return s;
  }

  function applySnippets(text, snips, ctx = {}) {
    let s = String(text || '');
    if (!Array.isArray(snips) || !snips.length) return s;
    const sorted = [...snips]
      .filter(n => n && String(n.trigger || '').trim())
      .sort((a, b) => String(b.trigger).length - String(a.trigger).length);
    for (const n of sorted) {
      const trig = String(n.trigger).trim();
      const esc = escapeRegExp(trig);
      const re = new RegExp(`(?<![\\p{L}\\p{N}_])${esc}(?![\\p{L}\\p{N}_])[.!]?`, 'giu');
      s = s.replace(re, () => expandPlaceholders(n.text, ctx));
    }
    return s;
  }

  function extractCommand(raw, wakeName) {
    const cleanWake = String(wakeName || 'Tinta').trim();
    if (!cleanWake) return null;
    const normWake = normalizeSearch(cleanWake).replace(/[^\p{L}\p{N}]/gu, '');
    if (!normWake) return null;

    // Trim Whisper leading/wrapping punctuation and quotes before matching greeting or wake word.
    const s = String(raw || '').trim().replace(/^[\s"'«»“”¡¿—–-]+/, '');
    if (!s) return null;

    const withGreeting = /^(oye|ey|ei|hola|hey|ok|okay|vale|dime|escucha)[\s,.:;!?¡¿…—–-]+([\p{L}\p{N}]+)([\s,.:;!?…—–-]+)(.*)$/isu.exec(s);
    if (withGreeting) {
      const heardWake = normalizeSearch(withGreeting[2]).replace(/[^\p{L}\p{N}]/gu, '');
      const instruction = (withGreeting[4] || '').replace(/^[\s"'«»“”—–-]+/, '').trim();
      if (heardWake === normWake && instruction) {
        return { greeting: withGreeting[1], wake: withGreeting[2], instruction };
      }
    }

    // Bare wake word ("Tinta, ...", "Tinta: ...", "¿Tinta? ...") requires an explicit punctuation delimiter
    // so ordinary prose starting with the same word is not intercepted as a command.
    const bareWake = /^([\p{L}\p{N}]+)\s*[,.:;!?…—–-]+\s*(.*)$/isu.exec(s);
    if (bareWake) {
      const heardWake = normalizeSearch(bareWake[1]).replace(/[^\p{L}\p{N}]/gu, '');
      const instruction = (bareWake[2] || '').replace(/^[\s"'«»“”—–-]+/, '').trim();
      if (heardWake === normWake && instruction) {
        return { greeting: '', wake: bareWake[1], instruction };
      }
    }

    return null;
  }

  function parseVoiceCommands(raw, opts = {}) {
    const enabled = opts.voiceCommands !== false;
    const spokenPunct = opts.spokenPunctuation === true;
    let s = String(raw || '');
    let enter = false;
    let cancel = false;

    if (!enabled) return { text: s.trim(), enter, cancel };

    const stripped = normalizeSearch(s).replace(/[^\p{L}\p{N}\s]/gu, '').trim();
    if (stripped === 'cancela dictado' || stripped === 'cancelar dictado' || stripped === 'anula dictado') {
      return { text: '', enter: false, cancel: true };
    }

    // Trailing submit commands (explicit verb + enter/intro/enviar so we never eat normal prose)
    const enterRe = /[\s,.;:]*\b(?:pulsa|presiona|aprieta|toca|dale\s+a|darle\s+a|tecla|press|hit)\s+(?:el\s+|la\s+)?(?:enter|intro|return|enviar)\b[\s.!]*$/iu;
    if (enterRe.test(s)) {
      enter = true;
      s = s.replace(enterRe, '');
    }

    // Structural break commands (Spanish + English)
    const structural = [
      [/[\s,.;:]*\b(?:punto\s+y\s+aparte|nuevo\s+p[aá]rrafo|p[aá]rrafo\s+nuevo|new\s+paragraph)\b[\s,.]*/giu, ' [[NP]] '],
      [/[\s,.;:]*\b(?:nueva\s+l[ií]nea|salto\s+de\s+l[ií]nea|siguiente\s+l[ií]nea|baja\s+de\s+l[ií]nea|l[ií]nea\s+nueva|new\s+line|next\s+line)\b[\s,.]*/giu, ' [[NL]] '],
      [/[\s,]*\b(?:tabulador|nuevo\s+tab)\b[\s,]*/giu, '[[TAB]]'],
      // Unambiguous Spanish punctuation commands
      [/[\s,]*\bpunto\s+y\s+seguido\b[\s,.]*/giu, '. '],
      [/[\s,]*\bpunto\s+y\s+coma\b[\s,.]*/giu, '; '],
      [/[\s,]*\bdos\s+puntos\b[\s,.]*/giu, ': '],
      [/[\s,]*\bpuntos\s+suspensivos\b[\s,.]*/giu, '… '],
      [/[\s,]*\b(?:abre|abrir)\s+(?:signo\s+de\s+)?interrogaci[oó]n\b[\s,.]*/giu, '¿'],
      [/[\s,]*\b(?:cierra|cerrar)\s+(?:signo\s+de\s+)?interrogaci[oó]n\b[\s,.]*/giu, '?'],
      [/[\s,]*\b(?:abre|abrir)\s+(?:signo\s+de\s+)?exclamaci[oó]n\b[\s,.]*/giu, '¡'],
      [/[\s,]*\b(?:cierra|cerrar)\s+(?:signo\s+de\s+)?exclamaci[oó]n\b[\s,.]*/giu, '!'],
      [/[\s,]*\b(?:abre|abrir)\s+par[eé]ntesis\b[\s,.]*/giu, ' ('],
      [/[\s,]*\b(?:cierra|cerrar)\s+par[eé]ntesis\b[\s,.]*/giu, ')'],
      [/[\s,]*\b(?:abre|abrir)\s+comillas\b[\s,.]*/giu, opts.quotes === 'guillemets' ? ' «' : ' "'],
      [/[\s,]*\b(?:cierra|cerrar)\s+comillas\b[\s,.]*/giu, opts.quotes === 'guillemets' ? '»' : '"'],
      [/[\s,]*\bguion\s+bajo\b[\s,]*/giu, '_'],
      [/[\s,]*\bbarra\s+inclinada\b[\s,]*/giu, '/'],
    ];

    for (const [re, rep] of structural) {
      s = s.replace(re, rep);
    }

    if (spokenPunct) {
      // Conservative single-word punctuation (only when explicitly enabled in Settings)
      s = s
        .replace(/(?<![\p{L}\p{N}_])coma(?![\p{L}\p{N}_])(?=\s|$)/giu, ',')
        .replace(/(?<![\p{L}\p{N}_])punto(?![\p{L}\p{N}_])(?=\s|$)(?!\s+de\s)/giu, '.')
        .replace(/\s+([,.;:!?…])/g, '$1');
    }

    return { text: s.trim(), enter, cancel };
  }

  function removeFillers(text, opts = {}) {
    if (opts.removeSpanishFillers === false) return String(text || '');
    let s = String(text || '');
    // Pure vocal hesitation sounds (safe anywhere with Unicode boundaries)
    s = s.replace(/(?<![\p{L}\p{N}_])(?:e+h+|e+m+|m{2,}|u+m+|u+h+|erm|uhm|mmm+)(?![\p{L}\p{N}_])[\s,.]*/giu, '');
    // Clause-initial / parenthetical Spanish filler pauses (conservative to avoid eating meaning)
    s = s.replace(/(?:^|(?<=[.!?¿¡\n]\s*))(?:bueno|pues|a\s+ver|en\s+plan|o\s+sea|nada|digamos)\s*,\s*/giu, '');
    s = s.replace(/,\s*(?:o\s+sea|en\s+plan|digamos|sabes|me\s+entiendes|¿no\?|¿sabes\?)\s*(?=[,.!?]|$)/giu, '');
    s = s.replace(/(?<![\p{L}\p{N}_])(?:you\s+know|i\s+mean)(?![\p{L}\p{N}_])[,.\s]*/giu, '');
    return s;
  }

  function applyDecimalComma(text, enabled) {
    if (!enabled) return String(text || '');
    // Avoid touching URLs, filenames (app.js), versions (1.2.3), or leading dot paths (.env)
    return String(text || '').replace(/\b\S+\b|\d+\.\d+/g, (tok) => {
      if (/^(?:https?:\/\/|www\.)/i.test(tok)) return tok;
      if (/^\d+\.\d+$/.test(tok)) return tok.replace('.', ',');
      return tok;
    });
  }

  function ensureSpanishOpeningMarks(text) {
    let s = String(text || '');
    if (!s.includes('?') && !s.includes('!')) return s;

    // Split keeping sentence delimiters, break tokens, and newlines
    const parts = s.split(/(\[\[N[PL]\]\]|\n+|[.!?…]+(?:\s+|$))/);
    for (let i = 0; i < parts.length; i += 2) {
      const seg = parts[i];
      const delim = parts[i + 1] || '';
      if (!seg || !delim) continue;
      if (delim.includes('?') && !seg.includes('¿')) {
        const m = /^(\s*)(.*)$/s.exec(seg);
        if (m && m[2]) parts[i] = m[1] + '¿' + m[2];
      } else if (delim.includes('!') && !seg.includes('¡')) {
        const m = /^(\s*)(.*)$/s.exec(seg);
        if (m && m[2]) parts[i] = m[1] + '¡' + m[2];
      }
    }
    return parts.join('');
  }

  function basicCleanup(raw, opts = {}) {
    let s = String(raw || '');
    s = removeFillers(s, opts);
    s = s
      .replace(/\s+([,.;:!?…»)])/g, '$1')
      .replace(/([¿¡«(])\s+/g, '$1')
      .replace(/[ \t]{2,}/g, ' ')
      .trim();

    if (!s) return '';

    // Capitalize first letter after optional opening punctuation/quotes
    s = s.replace(/^([¿¡«"'\s]*)([\p{Ll}])/u, (_, pre, ch) => pre + ch.toLocaleUpperCase('es-ES'));

    if (opts.decimalComma) {
      s = applyDecimalComma(s, true);
    }

    // Add terminal period unless ending in punctuation or a structural break token
    if (!/[.!?…:;)\]]$/.test(s) && !/\[\[N[PL]\]\]$/.test(s)) {
      s += '.';
    }

    if (opts.openingMarks !== false && (opts.lang === 'es' || opts.lang === 'auto' || !opts.lang)) {
      s = ensureSpanishOpeningMarks(s);
    }

    return s;
  }

  function restoreTokens(text) {
    return String(text || '')
      .replace(/(?:\s*\[\[N[PL]\]\]\s*)+/g, (m) => (m.includes('[[NP]]') ? '\n\n' : '\n'))
      .replace(/\[\[TAB\]\]/g, '\t')
      .replace(/(\n[¿¡«"'\s]*)([\p{Ll}])/gu, (_, a, b) => a + b.toLocaleUpperCase('es-ES'))
      .trim();
  }

  function needsAiPolish(text, cfg = {}) {
    const s = String(text || '');
    const mode = cfg.mode || 'clean';
    if (mode === 'raw') return false;
    if (mode !== 'clean') return true;
    const backtrackRe = /(?<![\p{L}\p{N}_])(?:mejor\s+dicho|perd[oó]n|quise\s+decir|en\s+realidad|no\s+espera|espera\s+no|o\s+mejor|bueno\s+no|rectifico|borra\s+eso|olvida\s+eso|m[aá]s\s+bien|actually|i\s+mean|no\s+wait|scratch\s+that|rather)(?![\p{L}\p{N}_])/iu;
    const listEsRe = /(?<![\p{L}\p{N}_])(?:uno|primero|primera|punto\s+uno|n[uú]mero\s+uno)(?![\p{L}\p{N}_]).+(?<![\p{L}\p{N}_])(?:dos|segundo|segunda|punto\s+dos|n[uú]mero\s+dos)(?![\p{L}\p{N}_])/isu;
    const listEnRe = /\b(?:one|first)\b.+\b(?:two|second)\b/is;
    if (backtrackRe.test(s) || listEsRe.test(s) || listEnRe.test(s)) return true;
    // Detect unpunctuated questions/exclamations or longer utterances
    if (countWords(s) >= 6) return true;
    return false;
  }

  function buildPolishPrompt(text, cfg = {}, dictEntries = []) {
    const mode = MODES.find(m => m.id === cfg.mode) || MODES[0];
    const instr = cfg.mode === 'custom'
      ? (String(cfg.custom || '').trim() || MODES[0].prompt)
      : mode.prompt;

    const terms = (dictEntries || [])
      .map(d => String(d.to || '').trim())
      .filter(Boolean)
      .slice(0, 80)
      .join(', ');

    const variantLine = cfg.variant === 'es-LATAM'
      ? 'Variante: español neutro latinoamericano natural.'
      : cfg.variant === 'other' || (cfg.lang && cfg.lang !== 'es' && cfg.lang !== 'auto')
        ? `Idioma de salida: ${cfg.lang}. Mantén el idioma original del dictado.`
        : 'Variante: castellano de España natural (evita calcos del inglés y usa léxico de España cuando corresponda).';

    const treatLine = cfg.treatment === 'usted'
      ? 'Tratamiento: usa siempre "usted" si te diriges al lector.'
      : cfg.treatment === 'tu'
        ? 'Tratamiento: usa "tú" si te diriges al lector.'
        : '';

    const quotesLine = cfg.quotes === 'guillemets'
      ? 'Comillas: usa comillas latinas «» para citas.'
      : 'Comillas: usa comillas rectas "" si hay citas.';

    const marksLine = cfg.openingMarks !== false
      ? 'Usa obligatoriamente los signos de apertura ¿ y ¡ en preguntas y exclamaciones en español.'
      : '';

    const decLine = cfg.decimalComma
      ? 'Usa coma decimal en números decimales en español (ej. 3,5), pero nunca alteres versiones (v2.0), rutas ni nombres de archivo.'
      : '';

    const rules = [
      instr,
      variantLine,
      treatLine,
      quotesLine,
      marksLine,
      decLine,
      'Si el hablante se corrige a mitad de frase ("mejor dicho", "perdón", "no espera", "o mejor", "en realidad", "rectifico", "actually", "scratch that"), conserva únicamente la versión corregida.',
      'Si enumera elementos con números o secuencias ("uno... dos... tres...", "primero... segundo..."), formatéalo como lista numerada con un elemento por línea.',
      'Conserva literalmente los marcadores [[NL]], [[NP]], [[TAB]], las URLs y cualquier texto expandido.',
      `Respeta exactamente la grafía de estos términos del diccionario: ${terms || '(ninguno)'}.`,
      'Devuelve ÚNICAMENTE el texto final listo para pegar, sin preámbulos, sin comillas envolventes ni explicaciones.',
    ].filter(Boolean).join('\n');

    return `${rules}\n\nTexto dictado:\n"""${text}"""`;
  }

  function buildCommandPrompt(instruction, selectedText, cfg = {}) {
    const langHint = cfg.lang && cfg.lang !== 'es' && cfg.lang !== 'auto'
      ? `Responde en el idioma solicitado o en ${cfg.lang}.`
      : 'Responde en castellano natural (salvo que la instrucción pida otro idioma).';
    if (selectedText && String(selectedText).trim()) {
      return [
        'Eres un asistente de escritura integrado en una aplicación de dictado.',
        'Aplica la siguiente instrucción hablada al texto seleccionado.',
        langHint,
        'Devuelve ÚNICAMENTE el texto reescrito listo para reemplazar la selección, sin preámbulo, sin comillas envolventes ni explicaciones.',
        `Instrucción: ${instruction}`,
        `Texto seleccionado:\n"""${selectedText}"""`,
      ].join('\n');
    }
    return [
      'Eres un asistente de escritura integrado en una aplicación de dictado.',
      'Cumple la siguiente instrucción hablada y devuelve ÚNICAMENTE el texto para insertar en el cursor.',
      langHint,
      'Sin preámbulo, sin comillas envolventes ni explicaciones.',
      `Instrucción: ${instruction}`,
    ].join('\n');
  }

  function buildWhisperPrompt(dictEntries = [], cfg = {}) {
    const seen = new Set();
    const terms = [];
    const pushTerm = (raw) => {
      const val = String(raw || '').trim();
      if (!val) return;
      const key = normalizeSearch(val);
      if (!key || seen.has(key)) return;
      seen.add(key);
      terms.push(val);
    };

    // Always bias Whisper toward Tinta and the active wake word so commands are not misheard (e.g. "tintero").
    pushTerm('Tinta');
    if (cfg && cfg.wake) pushTerm(cfg.wake);
    for (const d of (dictEntries || [])) {
      if (d && d.to) pushTerm(d.to);
    }

    const parts = [];
    if (cfg.lang === 'es' || !cfg.lang) {
      parts.push('Dictado en castellano con puntuación correcta, tildes, ñ, ¿? y ¡!.');
    }
    if (terms.length) {
      parts.push('Términos frecuentes: ' + terms.join(', ') + '.');
    }
    return parts.join(' ').slice(0, 600);
  }

  // Exact classic Whisper hallucinations emitted on silence or low-energy noise.
  const WHISPER_BOILERPLATE_ALWAYS = new Set([
    'gracias por ver el video',
    'gracias por ver este video',
    'gracias por ver el video y nos vemos en el proximo video',
    'gracias por ver el video nos vemos en el proximo video',
    'gracias por ver el video hasta la proxima',
    'gracias por ver el video suscribete',
    'gracias por ver',
    'gracias por su atencion',
    'muchas gracias por ver el video',
    'muchas gracias por su atencion',
    'no olvides suscribirte',
    'no olvides suscribirte y darle like',
    'suscribete al canal',
    'suscribete y dale like',
    'suscribete para mas videos',
    'subtitulos realizados por la comunidad de amara org',
    'subtitulos por la comunidad de amara org',
    'subtitulos creados por la comunidad de amara org',
    'subtitulado por la comunidad de amara org',
    'subtitulos en espanol',
    'thank you for watching',
    'thanks for watching',
    'please subscribe',
    'subtitles by the amara org community',
    'amara org',
    'musica',
    'aplausos',
    'silencio',
  ]);

  const WHISPER_BOILERPLATE_LOW_CONF = new Set([
    'gracias',
    'muchas gracias',
    'nos vemos',
    'hasta luego',
    'adios',
    'suscribete',
    'bye',
    'thank you',
    'thanks',
  ]);

  function isWhisperHallucination(text, meta = {}) {
    const raw = String(text || '').trim();
    if (!raw) return true;
    const norm = normalizeSearch(raw)
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!norm) return true;
    if (WHISPER_BOILERPLATE_ALWAYS.has(norm)) return true;
    if (/^(subtitulos?\s+(realizados|creados|hechos|por)|transcripcion\s+por|copyright)\b/.test(norm)) {
      return true;
    }
    const lowConf = Boolean(meta.lowEnergy) || (typeof meta.noSpeechProb === 'number' && meta.noSpeechProb >= 0.45);
    if (lowConf && WHISPER_BOILERPLATE_LOW_CONF.has(norm)) return true;
    if (lowConf) {
      const words = norm.split(' ').filter(Boolean);
      if (words.length >= 2 && new Set(words).size === 1) return true;
    }
    return false;
  }

  function processOffline(raw, cfg = {}, dictEntries = [], snips = [], ctx = {}) {
    const vc = parseVoiceCommands(raw, cfg);
    if (vc.cancel) return { text: '', enter: false, cancel: true, trail: '' };
    let s = applySnippets(applyDictionary(vc.text, dictEntries), snips, ctx);
    let trail = '';
    s = s.replace(/(?:\[\[N[PL]\]\]\s*)+$/g, (m) => {
      trail = m.includes('[[NP]]') ? '\n\n' : '\n';
      return '';
    });
    const out = cfg.mode === 'raw' ? s : basicCleanup(s, cfg);
    return {
      text: restoreTokens(out) + trail,
      enter: vc.enter,
      cancel: false,
      trail,
    };
  }

  return {
    MODES,
    DEFAULT_DICT,
    DEFAULT_SNIPS,
    unicodeWordRegex,
    normalizeSearch,
    countWords,
    formatSpanishDate,
    formatSpanishShortDate,
    formatSpanishTime,
    expandPlaceholders,
    applyDictionary,
    applySnippets,
    extractCommand,
    parseVoiceCommands,
    removeFillers,
    applyDecimalComma,
    ensureSpanishOpeningMarks,
    basicCleanup,
    restoreTokens,
    needsAiPolish,
    buildPolishPrompt,
    buildCommandPrompt,
    buildWhisperPrompt,
    isWhisperHallucination,
    processOffline,
  };
});
