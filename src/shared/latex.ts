/**
 * Lightweight, zero-dependency LaTeX-to-MathML renderer.
 * Designed for Antigravity MCP App strict CSP (`default-src 'none'`) without external fonts.
 */

function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const GREEK_LOWER: Record<string, string> = {
  alpha: 'α',
  beta: 'β',
  gamma: 'γ',
  delta: 'δ',
  epsilon: 'ϵ',
  varepsilon: 'ε',
  zeta: 'ζ',
  eta: 'η',
  theta: 'θ',
  vartheta: 'ϑ',
  iota: 'ι',
  kappa: 'κ',
  lambda: 'λ',
  mu: 'μ',
  nu: 'ν',
  xi: 'ξ',
  pi: 'π',
  varpi: 'ϖ',
  rho: 'ρ',
  varrho: 'ϱ',
  sigma: 'σ',
  varsigma: 'ς',
  tau: 'τ',
  upsilon: 'υ',
  phi: 'ϕ',
  varphi: 'φ',
  chi: 'χ',
  psi: 'ψ',
  omega: 'ω',
};

const GREEK_UPPER: Record<string, string> = {
  Gamma: 'Γ',
  Delta: 'Δ',
  Theta: 'Θ',
  Lambda: 'Λ',
  Xi: 'Ξ',
  Pi: 'Π',
  Sigma: 'Σ',
  Upsilon: 'Υ',
  Phi: 'Φ',
  Psi: 'Ψ',
  Omega: 'Ω',
};

const SYMBOLS: Record<string, { char: string; tag: 'mo' | 'mi' }> = {
  // Big operators
  sum: { char: '∑', tag: 'mo' },
  prod: { char: '∏', tag: 'mo' },
  coprod: { char: '∐', tag: 'mo' },
  int: { char: '∫', tag: 'mo' },
  iint: { char: '∬', tag: 'mo' },
  iiint: { char: '∭', tag: 'mo' },
  oint: { char: '∮', tag: 'mo' },
  bigcup: { char: '⋃', tag: 'mo' },
  bigcap: { char: '⋂', tag: 'mo' },
  bigoplus: { char: '⨁', tag: 'mo' },
  bigotimes: { char: '⨂', tag: 'mo' },
  // Binary ops & relations
  cdot: { char: '·', tag: 'mo' },
  cdots: { char: '⋯', tag: 'mo' },
  ldots: { char: '…', tag: 'mo' },
  dots: { char: '…', tag: 'mo' },
  vdots: { char: '⋮', tag: 'mo' },
  ddots: { char: '⋱', tag: 'mo' },
  times: { char: '×', tag: 'mo' },
  div: { char: '÷', tag: 'mo' },
  pm: { char: '±', tag: 'mo' },
  mp: { char: '∓', tag: 'mo' },
  ast: { char: '∗', tag: 'mo' },
  star: { char: '⋆', tag: 'mo' },
  circ: { char: '∘', tag: 'mo' },
  bullet: { char: '•', tag: 'mo' },
  oplus: { char: '⊕', tag: 'mo' },
  otimes: { char: '⊗', tag: 'mo' },
  odot: { char: '⊙', tag: 'mo' },
  ominus: { char: '⊖', tag: 'mo' },
  wedge: { char: '∧', tag: 'mo' },
  vee: { char: '∨', tag: 'mo' },
  cap: { char: '∩', tag: 'mo' },
  cup: { char: '∪', tag: 'mo' },
  setminus: { char: '∖', tag: 'mo' },
  le: { char: '≤', tag: 'mo' },
  leq: { char: '≤', tag: 'mo' },
  leqslant: { char: '⩽', tag: 'mo' },
  ge: { char: '≥', tag: 'mo' },
  geq: { char: '≥', tag: 'mo' },
  geqslant: { char: '⩾', tag: 'mo' },
  neq: { char: '≠', tag: 'mo' },
  ne: { char: '≠', tag: 'mo' },
  approx: { char: '≈', tag: 'mo' },
  sim: { char: '∼', tag: 'mo' },
  simeq: { char: '≃', tag: 'mo' },
  cong: { char: '≅', tag: 'mo' },
  equiv: { char: '≡', tag: 'mo' },
  propto: { char: '∝', tag: 'mo' },
  ll: { char: '≪', tag: 'mo' },
  gg: { char: '≫', tag: 'mo' },
  in: { char: '∈', tag: 'mo' },
  notin: { char: '∉', tag: 'mo' },
  ni: { char: '∋', tag: 'mo' },
  subset: { char: '⊂', tag: 'mo' },
  subseteq: { char: '⊆', tag: 'mo' },
  supset: { char: '⊃', tag: 'mo' },
  supseteq: { char: '⊇', tag: 'mo' },
  mid: { char: '∣', tag: 'mo' },
  parallel: { char: '∥', tag: 'mo' },
  perp: { char: '⊥', tag: 'mo' },
  // Arrows
  to: { char: '→', tag: 'mo' },
  rightarrow: { char: '→', tag: 'mo' },
  leftarrow: { char: '←', tag: 'mo' },
  leftrightarrow: { char: '↔', tag: 'mo' },
  Rightarrow: { char: '⇒', tag: 'mo' },
  Leftarrow: { char: '⇐', tag: 'mo' },
  Leftrightarrow: { char: '⇔', tag: 'mo' },
  iff: { char: '⟺', tag: 'mo' },
  implies: { char: '⟹', tag: 'mo' },
  longrightarrow: { char: '⟶', tag: 'mo' },
  mapsto: { char: '↦', tag: 'mo' },
  uparrow: { char: '↑', tag: 'mo' },
  downarrow: { char: '↓', tag: 'mo' },
  // Calculus / logic / misc
  partial: { char: '∂', tag: 'mo' },
  nabla: { char: '∇', tag: 'mo' },
  infty: { char: '∞', tag: 'mi' },
  forall: { char: '∀', tag: 'mo' },
  exists: { char: '∃', tag: 'mo' },
  neg: { char: '¬', tag: 'mo' },
  lnot: { char: '¬', tag: 'mo' },
  emptyset: { char: '∅', tag: 'mi' },
  varnothing: { char: '∅', tag: 'mi' },
  top: { char: '⊤', tag: 'mo' },
  bot: { char: '⊥', tag: 'mo' },
  prime: { char: '′', tag: 'mo' },
  ell: { char: 'ℓ', tag: 'mi' },
  hbar: { char: 'ℏ', tag: 'mi' },
  Re: { char: 'ℜ', tag: 'mi' },
  Im: { char: 'ℑ', tag: 'mi' },
  angle: { char: '∠', tag: 'mo' },
  degree: { char: '°', tag: 'mo' },
  triangle: { char: '△', tag: 'mo' },
  // Delimiters
  langle: { char: '⟨', tag: 'mo' },
  rangle: { char: '⟩', tag: 'mo' },
  lfloor: { char: '⌊', tag: 'mo' },
  rfloor: { char: '⌋', tag: 'mo' },
  lceil: { char: '⌈', tag: 'mo' },
  rceil: { char: '⌉', tag: 'mo' },
  vert: { char: '|', tag: 'mo' },
  Vert: { char: '‖', tag: 'mo' },
  '|': { char: '‖', tag: 'mo' },
  '{': { char: '{', tag: 'mo' },
  '}': { char: '}', tag: 'mo' },
  '%': { char: '%', tag: 'mo' },
  _: { char: '_', tag: 'mo' },
  '#': { char: '#', tag: 'mo' },
  '&': { char: '&', tag: 'mo' },
};

const NAMED_FUNCTIONS = new Set([
  'sin',
  'cos',
  'tan',
  'cot',
  'sec',
  'csc',
  'arcsin',
  'arccos',
  'arctan',
  'sinh',
  'cosh',
  'tanh',
  'exp',
  'log',
  'ln',
  'lg',
  'lim',
  'limsup',
  'liminf',
  'max',
  'min',
  'sup',
  'inf',
  'arg',
  'argmax',
  'argmin',
  'det',
  'dim',
  'ker',
  'deg',
  'gcd',
  'Pr',
  'softmax',
  'sigmoid',
  'ReLU',
  'GELU',
  'KL',
  'Var',
  'Cov',
  'tr',
  'rank',
  'diag',
  'sign',
]);

const UNDEROVER_OPS = new Set([
  'sum',
  'prod',
  'coprod',
  'bigcup',
  'bigcap',
  'bigoplus',
  'bigotimes',
  'lim',
  'limsup',
  'liminf',
  'max',
  'min',
  'sup',
  'inf',
  'argmax',
  'argmin',
]);

const ACCENT_MAP: Record<string, string> = {
  hat: '^',
  widehat: '^',
  tilde: '~',
  widetilde: '~',
  bar: '¯',
  overline: '¯',
  vec: '→',
  dot: '˙',
  ddot: '¨',
  check: 'ˇ',
  acute: '´',
  grave: '`',
};

const BLACKBOARD_MAP: Record<string, string> = {
  A: '𝔸', B: '𝔹', C: 'ℂ', D: '𝔻', E: '𝔼', F: '𝔽', G: '𝔾', H: 'ℍ', I: '𝕀',
  J: '𝕁', K: '𝕂', L: '𝕃', M: '𝕄', N: 'ℕ', O: '𝕆', P: 'ℙ', Q: 'ℚ', R: 'ℝ',
  S: '𝕊', T: '𝕋', U: '𝕌', V: '𝕍', W: '𝕎', X: '𝕏', Y: '𝕐', Z: 'ℤ',
  '1': '𝟙', '0': '𝟘',
};

const CALLIGRAPHIC_MAP: Record<string, string> = {
  A: '𝒜', B: 'ℬ', C: '𝒞', D: '𝒟', E: 'ℰ', F: 'ℱ', G: '𝒢', H: 'ℋ', I: 'ℐ',
  J: '𝒥', K: '𝒦', L: 'ℒ', M: 'ℳ', N: '𝒩', O: '𝒪', P: '𝒫', Q: '𝒬', R: 'ℛ',
  S: '𝒮', T: '𝒯', U: '𝒰', V: '𝒱', W: '𝒲', X: '𝒳', Y: '𝒴', Z: '𝒵',
};

const SPACING_COMMANDS: Record<string, string> = {
  ',': '0.16em',
  ':': '0.22em',
  ';': '0.27em',
  '!': '-0.12em',
  ' ': '0.25em',
  quad: '1em',
  qquad: '2em',
  enspace: '0.5em',
  thinspace: '0.16em',
};

interface ParsedAtom {
  html: string;
  preferUnderOver?: boolean;
}

class LatexParser {
  private readonly src: string;
  private readonly displayMode: boolean;
  private pos = 0;

  constructor(src: string, displayMode: boolean) {
    this.src = src;
    this.displayMode = displayMode;
  }

  private eof(): boolean {
    return this.pos >= this.src.length;
  }

  private peek(): string {
    return this.src[this.pos] || '';
  }

  private skipSpaces(): void {
    while (!this.eof() && /\s/.test(this.src[this.pos])) {
      this.pos++;
    }
  }

  private readCommandName(): string {
    // Assumes current char is '\'
    this.pos++;
    if (this.eof()) return '';
    const first = this.src[this.pos];
    if (/[a-zA-Z]/.test(first)) {
      const start = this.pos;
      while (!this.eof() && /[a-zA-Z]/.test(this.src[this.pos])) {
        this.pos++;
      }
      return this.src.slice(start, this.pos);
    }
    this.pos++;
    return first;
  }

  private readRawBraceGroup(): string {
    this.skipSpaces();
    if (this.peek() !== '{') {
      if (this.eof()) return '';
      const ch = this.src[this.pos++];
      return ch;
    }
    this.pos++; // skip '{'
    let depth = 1;
    const start = this.pos;
    while (!this.eof() && depth > 0) {
      const ch = this.src[this.pos];
      if (ch === '\\' && this.pos + 1 < this.src.length) {
        this.pos += 2;
        continue;
      }
      if (ch === '{') depth++;
      else if (ch === '}') depth--;
      this.pos++;
    }
    return this.src.slice(start, Math.max(start, this.pos - 1));
  }

  private readOptionalBracketRaw(): string | null {
    this.skipSpaces();
    if (this.peek() !== '[') return null;
    this.pos++;
    let depth = 1;
    const start = this.pos;
    while (!this.eof() && depth > 0) {
      const ch = this.src[this.pos];
      if (ch === '[') depth++;
      else if (ch === ']') depth--;
      this.pos++;
    }
    return this.src.slice(start, Math.max(start, this.pos - 1));
  }

  private parseSubExpression(subSrc: string): string {
    const p = new LatexParser(subSrc, this.displayMode);
    return p.parseSequence();
  }

  parseSequence(stopTokens?: string[]): string {
    const parts: string[] = [];
    while (!this.eof()) {
      this.skipSpaces();
      if (this.eof()) break;

      if (stopTokens) {
        let hitStop = false;
        for (const tok of stopTokens) {
          if (this.src.startsWith(tok, this.pos)) {
            hitStop = true;
            break;
          }
        }
        if (hitStop) break;
      }

      const ch = this.peek();
      if (ch === '}') {
        break;
      }

      const atom = this.parseAtomWithScripts();
      if (atom) parts.push(atom);
    }
    if (parts.length === 0) return '<mrow></mrow>';
    if (parts.length === 1) return parts[0];
    return `<mrow>${parts.join('')}</mrow>`;
  }

  private parseAtomWithScripts(): string {
    const base = this.parsePrimaryAtom();
    if (!base) return '';

    let sub: string | null = null;
    let sup: string | null = null;
    let forceLimits: boolean | null = null;

    while (!this.eof()) {
      this.skipSpaces();
      if (this.src.startsWith('\\limits', this.pos)) {
        this.pos += '\\limits'.length;
        forceLimits = true;
        continue;
      }
      if (this.src.startsWith('\\nolimits', this.pos)) {
        this.pos += '\\nolimits'.length;
        forceLimits = false;
        continue;
      }
      const ch = this.peek();
      if (ch === '_') {
        this.pos++;
        sub = this.parseScriptArgument();
      } else if (ch === '^') {
        this.pos++;
        sup = this.parseScriptArgument();
      } else if (ch === "'") {
        let primes = '';
        while (this.peek() === "'") {
          primes += '′';
          this.pos++;
        }
        sup = sup ? `<mrow>${sup}<mo>${primes}</mo></mrow>` : `<mo>${primes}</mo>`;
      } else {
        break;
      }
    }

    if (sub === null && sup === null) return base.html;

    const useUnderOver =
      forceLimits === true ||
      (forceLimits !== false && this.displayMode && Boolean(base.preferUnderOver));

    if (sub !== null && sup !== null) {
      return useUnderOver
        ? `<munderover>${base.html}${sub}${sup}</munderover>`
        : `<msubsup>${base.html}${sub}${sup}</msubsup>`;
    }
    if (sub !== null) {
      return useUnderOver
        ? `<munder>${base.html}${sub}</munder>`
        : `<msub>${base.html}${sub}</msub>`;
    }
    return useUnderOver
      ? `<mover>${base.html}${sup}</mover>`
      : `<msup>${base.html}${sup}</msup>`;
  }

  private parseScriptArgument(): string {
    this.skipSpaces();
    if (this.peek() === '{') {
      const raw = this.readRawBraceGroup();
      return this.parseSubExpression(raw);
    }
    const atom = this.parsePrimaryAtom();
    return atom ? atom.html : '<mrow></mrow>';
  }

  private parsePrimaryAtom(): ParsedAtom | null {
    this.skipSpaces();
    if (this.eof()) return null;

    const ch = this.peek();

    // Braced group
    if (ch === '{') {
      const raw = this.readRawBraceGroup();
      return { html: this.parseSubExpression(raw) };
    }

    // Number literal
    if (/[0-9]/.test(ch)) {
      const start = this.pos;
      while (!this.eof() && /[0-9.]/.test(this.src[this.pos])) {
        this.pos++;
      }
      return { html: `<mn>${escapeXml(this.src.slice(start, this.pos))}</mn>` };
    }

    // Single ASCII variable
    if (/[a-zA-Z]/.test(ch)) {
      this.pos++;
      return { html: `<mi>${escapeXml(ch)}</mi>` };
    }

    // Operators / punctuation
    if (!ch.startsWith('\\')) {
      this.pos++;
      const mapped = ch === '-' ? '−' : ch;
      return { html: `<mo>${escapeXml(mapped)}</mo>` };
    }

    // Backslash command
    const cmd = this.readCommandName();
    if (!cmd) return null;

    // Linebreak inside equations
    if (cmd === '\\') {
      return { html: '<mspace linebreak="newline"/>' };
    }

    // Spacing
    if (cmd in SPACING_COMMANDS) {
      return { html: `<mspace width="${SPACING_COMMANDS[cmd]}"/>` };
    }

    // Ignore sizing / style hints gracefully
    if (
      cmd === 'displaystyle' ||
      cmd === 'textstyle' ||
      cmd === 'scriptstyle' ||
      cmd === 'big' ||
      cmd === 'Big' ||
      cmd === 'bigg' ||
      cmd === 'Bigg' ||
      cmd === 'bigl' ||
      cmd === 'bigr' ||
      cmd === 'Bigl' ||
      cmd === 'Bigr' ||
      cmd === 'biggl' ||
      cmd === 'biggr'
    ) {
      return { html: '' };
    }

    // \left ... \right
    if (cmd === 'left') {
      const openDelim = this.readDelimiter();
      const inner = this.parseSequence(['\\right']);
      let closeDelim = '';
      if (this.src.startsWith('\\right', this.pos)) {
        this.pos += '\\right'.length;
        closeDelim = this.readDelimiter();
      }
      const openHtml = openDelim ? `<mo stretchy="true">${escapeXml(openDelim)}</mo>` : '';
      const closeHtml = closeDelim ? `<mo stretchy="true">${escapeXml(closeDelim)}</mo>` : '';
      return { html: `<mrow>${openHtml}${inner}${closeHtml}</mrow>` };
    }
    if (cmd === 'right') {
      this.readDelimiter();
      return { html: '' };
    }

    // \frac / \dfrac / \tfrac
    if (cmd === 'frac' || cmd === 'dfrac' || cmd === 'tfrac') {
      const num = this.parseSubExpression(this.readRawBraceGroup());
      const den = this.parseSubExpression(this.readRawBraceGroup());
      return { html: `<mfrac>${num}${den}</mfrac>` };
    }

    // \binom
    if (cmd === 'binom' || cmd === 'dbinom' || cmd === 'tbinom') {
      const top = this.parseSubExpression(this.readRawBraceGroup());
      const bot = this.parseSubExpression(this.readRawBraceGroup());
      return {
        html: `<mrow><mo stretchy="true">(</mo><mfrac linethickness="0">${top}${bot}</mfrac><mo stretchy="true">)</mo></mrow>`,
      };
    }

    // \sqrt[n]{x} or \sqrt{x}
    if (cmd === 'sqrt') {
      const rootOpt = this.readOptionalBracketRaw();
      const body = this.parseSubExpression(this.readRawBraceGroup());
      if (rootOpt !== null) {
        return { html: `<mroot>${body}${this.parseSubExpression(rootOpt)}</mroot>` };
      }
      return { html: `<msqrt>${body}</msqrt>` };
    }

    // Text & operatorname
    if (cmd === 'text' || cmd === 'textrm' || cmd === 'textup' || cmd === 'mbox') {
      const raw = this.readRawBraceGroup();
      return { html: `<mtext>${escapeXml(raw)}</mtext>` };
    }
    if (cmd === 'operatorname') {
      const raw = this.readRawBraceGroup();
      return {
        html: `<mo>${escapeXml(raw)}</mo>`,
        preferUnderOver: UNDEROVER_OPS.has(raw.trim()),
      };
    }

    // Font styles
    if (cmd === 'mathbb') {
      const raw = this.readRawBraceGroup();
      const mapped = [...raw].map((c) => BLACKBOARD_MAP[c] || c).join('');
      return { html: `<mi mathvariant="normal">${escapeXml(mapped)}</mi>` };
    }
    if (cmd === 'mathcal' || cmd === 'mathscr') {
      const raw = this.readRawBraceGroup();
      const mapped = [...raw].map((c) => CALLIGRAPHIC_MAP[c] || c).join('');
      return { html: `<mi mathvariant="normal">${escapeXml(mapped)}</mi>` };
    }
    if (cmd === 'mathbf' || cmd === 'boldsymbol' || cmd === 'bm' || cmd === 'textbf') {
      const inner = this.parseSubExpression(this.readRawBraceGroup());
      return { html: `<mstyle mathvariant="bold" style="font-weight:700">${inner}</mstyle>` };
    }
    if (cmd === 'mathrm' || cmd === 'mathsf' || cmd === 'mathtt') {
      const raw = this.readRawBraceGroup();
      if (/^[a-zA-Z0-9\s\-_]+$/.test(raw)) {
        return { html: `<mi mathvariant="normal">${escapeXml(raw)}</mi>` };
      }
      return { html: `<mstyle mathvariant="normal">${this.parseSubExpression(raw)}</mstyle>` };
    }
    if (cmd === 'mathit' || cmd === 'textit') {
      const inner = this.parseSubExpression(this.readRawBraceGroup());
      return { html: `<mstyle mathvariant="italic">${inner}</mstyle>` };
    }

    // Accents & over/under decorations
    if (cmd in ACCENT_MAP) {
      const inner = this.parseSubExpression(this.readRawBraceGroup());
      return { html: `<mover accent="true">${inner}<mo>${ACCENT_MAP[cmd]}</mo></mover>` };
    }
    if (cmd === 'underline') {
      const inner = this.parseSubExpression(this.readRawBraceGroup());
      return { html: `<munder accentunder="true">${inner}<mo>_</mo></munder>` };
    }
    if (cmd === 'underbrace') {
      const inner = this.parseSubExpression(this.readRawBraceGroup());
      return {
        html: `<munder>${inner}<mo stretchy="true">⏟</mo></munder>`,
        preferUnderOver: true,
      };
    }
    if (cmd === 'overbrace') {
      const inner = this.parseSubExpression(this.readRawBraceGroup());
      return {
        html: `<mover>${inner}<mo stretchy="true">⏞</mo></mover>`,
        preferUnderOver: true,
      };
    }
    if (cmd === 'overset') {
      const top = this.parseSubExpression(this.readRawBraceGroup());
      const base = this.parseSubExpression(this.readRawBraceGroup());
      return { html: `<mover>${base}${top}</mover>` };
    }
    if (cmd === 'underset') {
      const bot = this.parseSubExpression(this.readRawBraceGroup());
      const base = this.parseSubExpression(this.readRawBraceGroup());
      return { html: `<munder>${base}${bot}</munder>` };
    }
    if (cmd === 'color' || cmd === 'textcolor') {
      const colorName = this.readRawBraceGroup();
      if (cmd === 'textcolor') {
        const inner = this.parseSubExpression(this.readRawBraceGroup());
        return { html: `<mstyle mathcolor="${escapeXml(colorName)}">${inner}</mstyle>` };
      }
      return { html: '' };
    }

    // Environments: \begin{aligned}, \begin{cases}, \begin{pmatrix}, etc.
    if (cmd === 'begin') {
      const envName = this.readRawBraceGroup().trim();
      return { html: this.parseEnvironment(envName) };
    }

    // Greek letters
    if (cmd in GREEK_LOWER) {
      return { html: `<mi>${GREEK_LOWER[cmd]}</mi>` };
    }
    if (cmd in GREEK_UPPER) {
      return { html: `<mi mathvariant="normal">${GREEK_UPPER[cmd]}</mi>` };
    }

    // Named functions (\log, \softmax, \argmax, etc.)
    if (NAMED_FUNCTIONS.has(cmd)) {
      return {
        html: `<mo>${escapeXml(cmd)}</mo>`,
        preferUnderOver: UNDEROVER_OPS.has(cmd),
      };
    }

    // Standard symbols
    if (cmd in SYMBOLS) {
      const sym = SYMBOLS[cmd];
      return {
        html: `<${sym.tag}>${sym.char}</${sym.tag}>`,
        preferUnderOver: UNDEROVER_OPS.has(cmd),
      };
    }

    // Fallback: render unknown macro cleanly as upright text
    return { html: `<mi mathvariant="normal">${escapeXml(cmd)}</mi>` };
  }

  private readDelimiter(): string {
    this.skipSpaces();
    if (this.eof()) return '';
    const ch = this.peek();
    if (ch === '.') {
      this.pos++;
      return '';
    }
    if (ch === '\\') {
      const cmd = this.readCommandName();
      if (cmd in SYMBOLS) return SYMBOLS[cmd].char;
      return cmd;
    }
    this.pos++;
    return ch;
  }

  private parseEnvironment(envName: string): string {
    const endMarker = `\\end{${envName}}`;
    const endIdx = this.src.indexOf(endMarker, this.pos);
    const body =
      endIdx === -1 ? this.src.slice(this.pos) : this.src.slice(this.pos, endIdx);
    this.pos = endIdx === -1 ? this.src.length : endIdx + endMarker.length;

    const rawRows = body
      .split(/\\\\/)
      .map((r) => r.trim())
      .filter((r) => r.length > 0);

    const rowsHtml = rawRows
      .map((row) => {
        const cols = row.split('&').map((c) => c.trim());
        const cells = cols
          .map((c) => `<mtd>${this.parseSubExpression(c)}</mtd>`)
          .join('');
        return `<mtr>${cells}</mtr>`;
      })
      .join('');

    const table = `<mtable>${rowsHtml}</mtable>`;

    if (envName === 'pmatrix') {
      return `<mrow><mo stretchy="true">(</mo>${table}<mo stretchy="true">)</mo></mrow>`;
    }
    if (envName === 'bmatrix') {
      return `<mrow><mo stretchy="true">[</mo>${table}<mo stretchy="true">]</mo></mrow>`;
    }
    if (envName === 'Bmatrix') {
      return `<mrow><mo stretchy="true">{</mo>${table}<mo stretchy="true">}</mo></mrow>`;
    }
    if (envName === 'vmatrix') {
      return `<mrow><mo stretchy="true">|</mo>${table}<mo stretchy="true">|</mo></mrow>`;
    }
    if (envName === 'Vmatrix') {
      return `<mrow><mo stretchy="true">‖</mo>${table}<mo stretchy="true">‖</mo></mrow>`;
    }
    if (envName === 'cases') {
      return `<mrow><mo stretchy="true">{</mo>${table}</mrow>`;
    }
    return table;
  }
}

export function renderLatexToMathML(tex: string, displayMode: boolean): string {
  const trimmed = tex.trim();
  if (!trimmed) return '';
  try {
    const parser = new LatexParser(trimmed, displayMode);
    const inner = parser.parseSequence();
    const displayAttr = displayMode ? ' display="block"' : ' display="inline"';
    const cls = displayMode ? 'pr-math-block' : 'pr-math-inline';
    return `<span class="${cls}"><math xmlns="http://www.w3.org/1998/Math/MathML"${displayAttr}>${inner}</math></span>`;
  } catch {
    return `<code class="pr-math-fallback">${escapeXml(trimmed)}</code>`;
  }
}
