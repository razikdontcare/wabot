export const ADMIN_CONSOLE_COMMANDS_STYLES = `
    .commands-toolbar {
      display: grid;
      gap: 0.75rem;
      grid-template-columns: minmax(0, 2fr) minmax(150px, 1fr) minmax(150px, 1fr);
      align-items: end;
    }

    .commands-toolbar .field {
      grid-column: auto;
    }

    .commands-toolbar-actions {
      display: flex;
      gap: 0.5rem;
      flex-wrap: wrap;
      justify-content: flex-end;
    }

    .commands-table-wrap {
      max-height: 62vh;
    }

    .commands-badge {
      display: inline-flex;
      align-items: center;
      gap: 0.32rem;
      border: 1px solid var(--line);
      border-radius: 6px;
      padding: 0.2rem 0.52rem;
      min-height: 26px;
      font-size: 0.72rem;
      font-weight: 600;
      letter-spacing: 0.03em;
      text-transform: uppercase;
      color: var(--text-muted);
      background: var(--surface-subtle);
      white-space: nowrap;
    }

    .commands-badge.commands-source-builtin {
      border-color: color-mix(in srgb, var(--accent) 28%, var(--line));
      color: var(--accent);
      background: var(--accent-soft);
    }

    .commands-badge.commands-source-custom {
      border-color: color-mix(in srgb, var(--warn) 34%, var(--line));
      color: var(--warn);
      background: var(--warn-soft);
    }

    button.commands-badge {
      cursor: pointer;
    }

    button.commands-badge:hover {
      filter: brightness(0.96);
    }

    .commands-badge.commands-status-enabled {
      border-color: color-mix(in srgb, var(--success) 34%, var(--line));
      color: var(--success);
      background: var(--success-soft);
    }

    .commands-badge.commands-status-disabled {
      border-color: color-mix(in srgb, var(--danger) 34%, var(--line));
      color: var(--danger);
      background: var(--danger-soft);
    }

    .commands-actions {
      display: flex;
      gap: 0.35rem;
      flex-wrap: wrap;
    }

    .commands-actions button {
      min-height: 32px;
      padding: 0.28rem 0.62rem;
      border-radius: 6px;
      font-size: 0.78rem;
    }

    .commands-actions button.commands-danger {
      border-color: color-mix(in srgb, var(--danger) 36%, var(--line));
      color: var(--danger);
      background: var(--danger-soft);
    }

    /* Slide-Over Drawer for Command Create / Edit */
    .commands-form-panel {
      position: fixed;
      inset: 0;
      z-index: 60;
      display: flex;
      justify-content: flex-end;
    }

    .commands-form-panel[hidden] {
      display: none;
    }

    .commands-drawer-backdrop {
      position: absolute;
      inset: 0;
      background: rgba(18, 17, 15, 0.48);
      backdrop-filter: blur(2px);
    }

    .commands-drawer-sheet {
      position: relative;
      z-index: 1;
      width: min(560px, 100%);
      height: 100%;
      background: var(--surface);
      border-left: 1px solid var(--line);
      box-shadow: -20px 0 50px rgba(0, 0, 0, 0.18);
      padding: 1.4rem 1.5rem 2rem;
      overflow-y: auto;
      display: grid;
      align-content: start;
      gap: 1.15rem;
      animation: drawerSlide 220ms cubic-bezier(0.2, 0.8, 0.2, 1) both;
    }

    .commands-drawer-head {
      display: flex;
      justify-content: space-between;
      align-items: start;
      gap: 0.8rem;
      padding-bottom: 0.9rem;
      border-bottom: 1px solid var(--line);
    }

    .commands-drawer-head h2 {
      margin: 0 0 0.2rem;
      font-family: 'Fraunces', serif;
      font-size: 1.3rem;
      font-weight: 600;
    }

    .commands-form-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 0.85rem;
    }

    .commands-form-grid .field {
      grid-column: auto;
    }

    .commands-form-grid .commands-field-wide {
      grid-column: 1 / -1;
    }

    .commands-drawer-actions {
      justify-content: flex-end;
      padding-top: 0.6rem;
      border-top: 1px solid var(--line);
    }

    .commands-cheatsheet {
      font-size: 0.76rem;
      line-height: 1.55;
    }

    .commands-cheatsheet .mono {
      color: var(--text);
      background: var(--surface-subtle);
      border: 1px solid var(--line);
      border-radius: 4px;
      padding: 0.04rem 0.3rem;
      font-size: 0.73rem;
    }

    .commands-empty {
      color: var(--text-muted);
      font-size: 0.86rem;
      text-align: center;
      padding: 1.8rem 0.75rem;
    }

    @keyframes drawerSlide {
      from {
        transform: translateX(24px);
        opacity: 0;
      }
      to {
        transform: translateX(0);
        opacity: 1;
      }
    }

    @media (max-width: 960px) {
      .commands-toolbar {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }

      .commands-toolbar .commands-toolbar-search {
        grid-column: 1 / -1;
      }
    }

    @media (max-width: 640px) {
      .commands-toolbar,
      .commands-form-grid {
        grid-template-columns: 1fr;
      }

      .commands-form-grid .commands-field-wide {
        grid-column: auto;
      }

      .commands-drawer-sheet {
        padding: 1.1rem 1rem 1.8rem;
      }
    }
`;
