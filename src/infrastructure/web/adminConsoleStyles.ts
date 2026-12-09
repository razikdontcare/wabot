import { ADMIN_CONSOLE_COMMANDS_STYLES } from "./adminConsoleCommandsStyles.js";

export const ADMIN_CONSOLE_STYLES = `:root {
      --bg: #f6f4ee;
      --rail-bg: #efece4;
      --surface: #ffffff;
      --surface-subtle: #f9f7f2;
      --line: #e2ddd2;
      --line-strong: #cfc9bc;
      --text: #181715;
      --text-muted: #656057;
      --accent: #1d5446;
      --accent-hover: #154035;
      --accent-soft: #e7f0ed;
      --success: #166534;
      --success-soft: #eaf5ee;
      --warn: #92400e;
      --warn-soft: #fdf4e7;
      --danger: #a62c22;
      --danger-soft: #fbeeed;
      --radius: 10px;
      --radius-sm: 7px;
      --shadow-toast: 0 14px 34px -12px rgba(24, 23, 21, 0.24);
      --log-bg: #16171a;
      --log-line: #282b31;
      --log-text: #e3e6eb;
    }

    :root[data-theme="dark"] {
      --bg: #121315;
      --rail-bg: #17191c;
      --surface: #1c1e22;
      --surface-subtle: #16181b;
      --line: #2a2d34;
      --line-strong: #393d47;
      --text: #f0eee9;
      --text-muted: #9b978e;
      --accent: #4ca38c;
      --accent-hover: #3d8c77;
      --accent-soft: rgba(76, 163, 140, 0.14);
      --success: #5cc485;
      --success-soft: rgba(92, 196, 133, 0.14);
      --warn: #e5ad5b;
      --warn-soft: rgba(229, 173, 91, 0.14);
      --danger: #e4766c;
      --danger-soft: rgba(228, 118, 108, 0.14);
      --shadow-toast: 0 16px 38px -12px rgba(0, 0, 0, 0.55);
      --log-bg: #0f1012;
      --log-line: #252830;
      --log-text: #e3e6eb;
    }

    *,
    *::before,
    *::after {
      box-sizing: border-box;
    }

    html,
    body {
      margin: 0;
      padding: 0;
      min-height: 100%;
      background: var(--bg);
      color: var(--text);
      font-family: 'Manrope', -apple-system, BlinkMacSystemFont, sans-serif;
      font-size: 14.5px;
      line-height: 1.5;
      -webkit-font-smoothing: antialiased;
    }

    a {
      color: inherit;
      text-decoration: none;
    }

    a[href],
    button:not(:disabled),
    select:not(:disabled),
    label[for],
    input[type="checkbox"]:not(:disabled) {
      cursor: pointer;
    }

    button:disabled,
    input:disabled,
    select:disabled,
    textarea:disabled {
      cursor: not-allowed;
      opacity: 0.58;
    }

    /* App Shell */
    .app-shell {
      display: grid;
      grid-template-columns: 248px minmax(0, 1fr);
      min-height: 100vh;
    }

    .rail-backdrop {
      display: none;
    }

    .rail {
      position: sticky;
      top: 0;
      height: 100vh;
      background: var(--rail-bg);
      border-right: 1px solid var(--line);
      padding: 1.25rem 0.95rem 1rem;
      display: flex;
      flex-direction: column;
      gap: 1.15rem;
      overflow-y: auto;
    }

    .rail-brand {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
      padding: 0 0.35rem;
    }

    .brand-lockup {
      display: flex;
      align-items: center;
      gap: 0.68rem;
    }

    .brand-monogram {
      width: 34px;
      height: 34px;
      border-radius: 8px;
      background: var(--accent);
      color: #ffffff;
      font-family: 'Fraunces', serif;
      font-weight: 700;
      font-size: 1.1rem;
      display: grid;
      place-items: center;
      flex-shrink: 0;
    }

    .brand-title {
      font-family: 'Fraunces', serif;
      font-size: 1.08rem;
      font-weight: 700;
      letter-spacing: -0.01em;
      line-height: 1.2;
    }

    .brand-sub {
      font-size: 0.74rem;
      color: var(--text-muted);
    }

    .rail-close {
      display: none;
    }

    .rail-status {
      padding: 0.72rem 0.78rem;
      border: 1px solid var(--line);
      border-radius: var(--radius-sm);
      background: var(--surface);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
    }

    .rail-status-label {
      font-size: 0.74rem;
      font-weight: 600;
      color: var(--text-muted);
    }

    .rail-nav {
      display: grid;
      gap: 1.15rem;
      align-content: start;
      flex: 1;
    }

    .nav-group {
      display: grid;
      gap: 0.22rem;
    }

    .nav-group-label {
      font-size: 0.69rem;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.08em;
      color: var(--text-muted);
      padding: 0 0.6rem 0.25rem;
    }

    .nav-item {
      display: flex;
      align-items: center;
      gap: 0.65rem;
      min-height: 40px;
      padding: 0.45rem 0.68rem;
      border-radius: var(--radius-sm);
      font-size: 0.87rem;
      font-weight: 600;
      color: var(--text-muted);
      border: 1px solid transparent;
      transition: background 140ms ease, color 140ms ease, border-color 140ms ease;
    }

    .nav-item:hover {
      background: color-mix(in srgb, var(--surface) 72%, transparent);
      color: var(--text);
    }

    .nav-item.is-active {
      background: var(--surface);
      color: var(--text);
      border-color: var(--line);
      box-shadow: 0 1px 2px rgba(0, 0, 0, 0.04);
    }

    .nav-item.is-active svg {
      color: var(--accent);
    }

    .rail-footer {
      border-top: 1px solid var(--line);
      padding-top: 0.8rem;
      display: grid;
    }

    .rail-action {
      width: 100%;
      justify-content: center;
    }

    /* Main Workspace */
    .workspace {
      min-width: 0;
      display: flex;
      flex-direction: column;
    }

    .topbar {
      position: sticky;
      top: 0;
      z-index: 20;
      background: color-mix(in srgb, var(--bg) 92%, transparent);
      backdrop-filter: blur(8px);
      border-bottom: 1px solid var(--line);
      padding: 0.9rem 1.75rem;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 1rem;
    }

    .topbar-left {
      display: flex;
      align-items: center;
      gap: 0.75rem;
      min-width: 0;
    }

    .mobile-menu-btn {
      display: none;
    }

    .topbar-heading h1 {
      margin: 0;
      font-family: 'Fraunces', serif;
      font-size: 1.45rem;
      font-weight: 600;
      letter-spacing: -0.015em;
      line-height: 1.2;
    }

    .topbar-heading p {
      margin: 0.14rem 0 0;
      font-size: 0.84rem;
      color: var(--text-muted);
    }

    .topbar-actions {
      display: flex;
      align-items: center;
      gap: 0.55rem;
      flex-shrink: 0;
    }

    /* Architectural Hairline Summary Strip */
    .summary-strip {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      background: var(--surface);
      border-bottom: 1px solid var(--line);
    }

    .summary-cell {
      padding: 0.85rem 1.4rem;
      border-right: 1px solid var(--line);
      display: grid;
      gap: 0.1rem;
    }

    .summary-cell:last-child {
      border-right: none;
    }

    .summary-label {
      font-size: 0.7rem;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.07em;
      color: var(--text-muted);
    }

    .summary-value {
      font-size: 1.02rem;
      font-weight: 700;
      color: var(--text);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .summary-note {
      font-size: 0.75rem;
      color: var(--text-muted);
    }

    /* Sections & Tabbed Views */
    .sections {
      padding: 1.5rem 1.75rem 2.8rem;
      max-width: 1320px;
      width: 100%;
    }

    .panel {
      display: none;
      gap: 1.15rem;
    }

    .panel.is-active-view {
      display: grid;
      animation: fadeStep 180ms ease both;
    }

    .panel-bar {
      display: flex;
      justify-content: space-between;
      align-items: end;
      gap: 1rem;
      flex-wrap: wrap;
    }

    .panel-bar h2 {
      margin: 0 0 0.15rem;
      font-family: 'Fraunces', serif;
      font-size: 1.2rem;
      font-weight: 600;
    }

    .panel-bar p {
      margin: 0;
      font-size: 0.84rem;
      color: var(--text-muted);
    }

    /* Grid & Cards */
    .grid {
      display: grid;
      grid-template-columns: repeat(12, minmax(0, 1fr));
      gap: 1.1rem;
      align-items: start;
    }

    .card {
      grid-column: span 12;
      background: var(--surface);
      border: 1px solid var(--line);
      border-radius: var(--radius);
      padding: 1.2rem 1.25rem;
      display: grid;
      gap: 0.95rem;
    }

    .card-head {
      display: flex;
      justify-content: space-between;
      align-items: start;
      gap: 0.75rem;
      flex-wrap: wrap;
    }

    .card-head h2 {
      margin: 0;
      font-family: 'Fraunces', serif;
      font-size: 1.12rem;
      font-weight: 600;
      letter-spacing: -0.01em;
    }

    .card-head h3 {
      margin: 0;
      font-size: 0.78rem;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.07em;
      color: var(--text-muted);
    }

    .card-sub {
      margin: 0.15rem 0 0;
      font-size: 0.82rem;
      color: var(--text-muted);
    }

    /* Key-Value Lists */
    .kv-list {
      display: grid;
      border-top: 1px solid var(--line);
    }

    .kv-row {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      gap: 0.85rem;
      padding: 0.62rem 0;
      border-bottom: 1px solid var(--line);
    }

    .kv-label {
      font-size: 0.8rem;
      color: var(--text-muted);
      font-weight: 500;
      flex-shrink: 0;
    }

    .kv-value {
      font-size: 0.86rem;
      font-weight: 600;
      text-align: right;
      overflow-wrap: anywhere;
    }

    /* Status Chip */
    .chip {
      display: inline-flex;
      align-items: center;
      gap: 0.38rem;
      padding: 0.2rem 0.62rem;
      border-radius: 6px;
      font-size: 0.74rem;
      font-weight: 700;
      letter-spacing: 0.02em;
      border: 1px solid var(--line);
      background: var(--surface-subtle);
      color: var(--text-muted);
      white-space: nowrap;
    }

    .chip::before {
      content: "";
      width: 7px;
      height: 7px;
      border-radius: 999px;
      background: currentColor;
    }

    .chip.connected {
      color: var(--success);
      background: var(--success-soft);
      border-color: color-mix(in srgb, var(--success) 32%, var(--line));
    }

    .chip.qr_ready,
    .chip.disconnected {
      color: var(--warn);
      background: var(--warn-soft);
      border-color: color-mix(in srgb, var(--warn) 32%, var(--line));
    }

    .chip.error,
    .chip.unavailable {
      color: var(--danger);
      background: var(--danger-soft);
      border-color: color-mix(in srgb, var(--danger) 32%, var(--line));
    }

    /* Forms & Controls */
    form {
      display: grid;
      gap: 0.85rem;
    }

    .form-grid {
      display: grid;
      grid-template-columns: repeat(12, minmax(0, 1fr));
      gap: 0.85rem;
    }

    .field {
      display: grid;
      gap: 0.34rem;
      align-content: start;
    }

    .field.grow {
      flex: 1 1 200px;
    }

    .field.w-compact {
      width: 96px;
    }

    .field.w-level {
      width: 150px;
    }

    .toolbar-inline {
      display: flex;
      gap: 0.7rem;
      flex-wrap: wrap;
      align-items: end;
    }

    label {
      font-size: 0.74rem;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--text-muted);
    }

    input:not([type="checkbox"]),
    textarea,
    select {
      width: 100%;
      font: inherit;
      font-size: 0.88rem;
      color: var(--text);
      background: var(--surface-subtle);
      border: 1px solid var(--line-strong);
      border-radius: var(--radius-sm);
      min-height: 40px;
      padding: 0.5rem 0.72rem;
      transition: border-color 140ms ease, box-shadow 140ms ease, background 140ms ease;
    }

    textarea {
      min-height: 92px;
      resize: vertical;
      line-height: 1.5;
    }

    input:not([type="checkbox"]):focus,
    textarea:focus,
    select:focus {
      outline: none;
      background: var(--surface);
      border-color: var(--accent);
      box-shadow: 0 0 0 3px var(--accent-soft);
    }

    /* Tactile Toggle Switches */
    .toggle-group {
      display: grid;
      border: 1px solid var(--line);
      border-radius: var(--radius-sm);
      overflow: hidden;
    }

    .toggle-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 1rem;
      padding: 0.72rem 0.9rem;
      background: var(--surface);
      border-bottom: 1px solid var(--line);
      text-transform: none;
      letter-spacing: 0;
      color: var(--text);
      font-weight: 500;
    }

    .toggle-row:last-child {
      border-bottom: none;
    }

    .toggle-row:hover {
      background: var(--surface-subtle);
    }

    .toggle-row.compact {
      border: 1px solid var(--line);
      border-radius: var(--radius-sm);
      min-height: 44px;
      padding: 0.5rem 0.78rem;
    }

    .toggle-copy {
      display: grid;
      gap: 0.08rem;
    }

    .toggle-title {
      font-size: 0.86rem;
      font-weight: 600;
      color: var(--text);
    }

    .toggle-desc {
      font-size: 0.77rem;
      color: var(--text-muted);
      font-weight: 400;
    }

    input.switch {
      appearance: none;
      -webkit-appearance: none;
      width: 40px;
      height: 22px;
      border-radius: 999px;
      background: var(--line-strong);
      position: relative;
      flex-shrink: 0;
      margin: 0;
      transition: background 160ms ease;
    }

    input.switch::after {
      content: "";
      position: absolute;
      top: 3px;
      left: 3px;
      width: 16px;
      height: 16px;
      border-radius: 999px;
      background: #ffffff;
      box-shadow: 0 1px 2px rgba(0, 0, 0, 0.25);
      transition: transform 160ms ease;
    }

    input.switch:checked {
      background: var(--accent);
    }

    input.switch:checked::after {
      transform: translateX(18px);
    }

    input.switch:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: 2px;
    }

    /* Buttons */
    .btn-row {
      display: flex;
      gap: 0.5rem;
      flex-wrap: wrap;
      align-items: center;
    }

    button {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 0.42rem;
      font: inherit;
      font-size: 0.85rem;
      font-weight: 600;
      min-height: 38px;
      padding: 0.46rem 0.88rem;
      border-radius: var(--radius-sm);
      border: 1px solid var(--line-strong);
      background: var(--surface);
      color: var(--text);
      transition: background 140ms ease, border-color 140ms ease, color 140ms ease;
    }

    button:hover:not(:disabled) {
      background: var(--surface-subtle);
      border-color: var(--text-muted);
    }

    button:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: 2px;
    }

    button.primary {
      background: var(--accent);
      border-color: var(--accent);
      color: #ffffff;
    }

    button.primary:hover:not(:disabled) {
      background: var(--accent-hover);
      border-color: var(--accent-hover);
    }

    button.ghost {
      background: transparent;
      border-color: var(--line);
      color: var(--text-muted);
    }

    button.ghost:hover:not(:disabled) {
      background: var(--surface-subtle);
      color: var(--text);
    }

    button.danger-text {
      color: var(--danger);
    }

    button.btn-sm {
      min-height: 32px;
      padding: 0.28rem 0.65rem;
      font-size: 0.78rem;
    }

    .icon-btn {
      width: 38px;
      height: 38px;
      padding: 0;
      border-radius: var(--radius-sm);
    }

    /* QR Box */
    .qr-box {
      border: 1px solid var(--line);
      border-radius: var(--radius-sm);
      min-height: 236px;
      background: var(--surface-subtle);
      display: grid;
      place-items: center;
      padding: 0.9rem;
    }

    .qr-box img {
      width: min(100%, 228px);
      height: auto;
      border-radius: 4px;
      background: #ffffff;
      display: block;
    }

    .qr-box img:not([src]) {
      display: none;
    }

    /* Tables */
    .table-wrap {
      border: 1px solid var(--line);
      border-radius: var(--radius-sm);
      overflow: auto;
      background: var(--surface);
    }

    table {
      width: 100%;
      border-collapse: collapse;
      min-width: 560px;
      font-size: 0.84rem;
    }

    th,
    td {
      padding: 0.68rem 0.78rem;
      border-bottom: 1px solid var(--line);
      text-align: left;
      vertical-align: top;
    }

    th {
      font-size: 0.7rem;
      font-weight: 700;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: var(--text-muted);
      background: var(--surface-subtle);
      position: sticky;
      top: 0;
      z-index: 1;
    }

    tbody tr:last-child td {
      border-bottom: none;
    }

    tbody tr:hover {
      background: var(--surface-subtle);
    }

    /* Logs Terminal */
    .logs-toolbar {
      display: flex;
      gap: 0.75rem;
      flex-wrap: wrap;
      align-items: end;
    }

    .logs-toolbar-right {
      display: flex;
      gap: 0.45rem;
      flex-wrap: wrap;
    }

    .log-shell {
      border: 1px solid var(--log-line);
      border-radius: var(--radius-sm);
      background: var(--log-bg);
      color: var(--log-text);
      min-height: 360px;
      max-height: 62vh;
      overflow: auto;
      padding: 0.85rem 0.95rem;
      font-family: 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace;
      display: grid;
      align-content: start;
      gap: 0.16rem;
    }

    .log-line {
      white-space: pre-wrap;
      word-break: break-word;
      font-size: 0.76rem;
      line-height: 1.5;
      padding: 0.1rem 0;
    }

    .level-error {
      color: #f39c94;
    }

    .level-warn {
      color: #e9c47a;
    }

    .level-info {
      color: #9ed4ba;
    }

    .level-debug,
    .level-verbose {
      color: #b7bec9;
    }

    /* Toast Notice */
    .notice {
      position: fixed;
      right: 1.4rem;
      bottom: 1.4rem;
      z-index: 80;
      max-width: min(400px, calc(100vw - 2rem));
      border-radius: var(--radius-sm);
      border: 1px solid var(--line-strong);
      background: var(--surface);
      color: var(--text);
      box-shadow: var(--shadow-toast);
      padding: 0.78rem 1rem;
      font-size: 0.86rem;
      font-weight: 600;
      display: none;
    }

    .notice.show {
      display: block;
      animation: fadeStep 180ms ease both;
    }

    .notice.success {
      border-color: var(--success);
      background: var(--success-soft);
      color: var(--success);
    }

    .notice.error {
      border-color: var(--danger);
      background: var(--danger-soft);
      color: var(--danger);
    }

    .mono {
      font-family: 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace;
    }

    .meta {
      margin: 0;
      font-size: 0.78rem;
      color: var(--text-muted);
      line-height: 1.45;
    }

    .text-danger {
      color: var(--danger);
    }

    .text-success {
      color: var(--success);
    }

    .muted {
      color: var(--text-muted);
    }

    /* Responsive Desktop Grid Spans */
    @media (min-width: 960px) {
      .span-3 { grid-column: span 3; }
      .span-4 { grid-column: span 4; }
      .span-5 { grid-column: span 5; }
      .span-6 { grid-column: span 6; }
      .span-7 { grid-column: span 7; }
      .span-8 { grid-column: span 8; }
    }

    @media (max-width: 959px) {
      .app-shell {
        grid-template-columns: 1fr;
      }

      .mobile-menu-btn,
      .rail-close {
        display: inline-flex;
      }

      .rail {
        position: fixed;
        top: 0;
        left: 0;
        bottom: 0;
        width: min(280px, 84vw);
        z-index: 50;
        transform: translateX(-100%);
        transition: transform 200ms cubic-bezier(0.2, 0.8, 0.2, 1);
        box-shadow: 16px 0 40px rgba(0, 0, 0, 0.22);
      }

      .rail.is-open {
        transform: translateX(0);
      }

      .rail-backdrop {
        position: fixed;
        inset: 0;
        z-index: 45;
        background: rgba(18, 17, 15, 0.45);
      }

      .rail-backdrop:not([hidden]) {
        display: block;
      }

      .topbar {
        padding: 0.8rem 1rem;
      }

      .topbar-heading p {
        display: none;
      }

      .summary-strip {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }

      .summary-cell:nth-child(2) {
        border-right: none;
      }

      .summary-cell:nth-child(1),
      .summary-cell:nth-child(2) {
        border-bottom: 1px solid var(--line);
      }

      .sections {
        padding: 1rem 1rem 2.4rem;
      }

      .form-grid .field {
        grid-column: span 12;
      }
    }

    @media (max-width: 540px) {
      .summary-cell {
        padding: 0.72rem 0.9rem;
      }

      .field.w-level,
      .field.w-compact {
        width: 100%;
      }
    }

    @media (prefers-reduced-motion: reduce) {
      *,
      *::before,
      *::after {
        animation: none !important;
        transition: none !important;
      }
    }

    @keyframes fadeStep {
      from {
        opacity: 0;
        transform: translateY(5px);
      }
      to {
        opacity: 1;
        transform: translateY(0);
      }
    }` + ADMIN_CONSOLE_COMMANDS_STYLES;
