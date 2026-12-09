import { ADMIN_CONSOLE_COMMANDS_BODY } from "./adminConsoleCommandsBody.js";

export const ADMIN_CONSOLE_BODY = `<div class="app-shell">
    <div id="railBackdrop" class="rail-backdrop" hidden></div>

    <aside id="navRail" class="rail" aria-label="Primary Sidebar">
      <div class="rail-brand">
        <div class="brand-lockup">
          <span class="brand-monogram" aria-hidden="true">N</span>
          <div>
            <div class="brand-title">Nexa Console</div>
            <div class="brand-sub">WhatsApp Operations</div>
          </div>
        </div>
        <button id="closeRailBtn" class="icon-btn rail-close" type="button" aria-label="Close navigation menu">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12"/></svg>
        </button>
      </div>

      <div class="rail-status">
        <span class="rail-status-label">WhatsApp Link</span>
        <span id="connectionBadge" class="chip">Checking status</span>
      </div>

      <nav class="rail-nav" aria-label="Section Navigation">
        <div class="nav-group">
          <span class="nav-group-label">Monitor</span>
          <a href="#overview" class="nav-item is-active" data-section="overview">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/></svg>
            <span>Overview</span>
          </a>
          <a href="#operations" class="nav-item" data-section="operations">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 12h-4l-3 9L9 3l-3 9H2"/></svg>
            <span>Health &amp; System</span>
          </a>
          <a href="#analytics" class="nav-item" data-section="analytics">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3v18h18"/><path d="M18 17V9"/><path d="M13 17V5"/><path d="M8 17v-3"/></svg>
            <span>Usage &amp; Games</span>
          </a>
        </div>

        <div class="nav-group">
          <span class="nav-group-label">Manage</span>
          <a href="#commands" class="nav-item" data-section="commands">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>
            <span>Commands</span>
          </a>
          <a href="#configuration" class="nav-item" data-section="configuration">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
            <span>Settings &amp; Roles</span>
          </a>
          <a href="#logs" class="nav-item" data-section="logs">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>
            <span>Live Logs</span>
          </a>
        </div>
      </nav>

      <div class="rail-footer">
        <button id="themeToggleBtn" class="ghost rail-action" type="button" aria-label="Toggle color theme">
          <span id="themeToggleLabel">Dark Mode</span>
        </button>
      </div>
    </aside>

    <div class="workspace">
      <header class="topbar">
        <div class="topbar-left">
          <button id="openRailBtn" class="icon-btn mobile-menu-btn" type="button" aria-label="Open navigation menu" aria-expanded="false" aria-controls="navRail">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg>
          </button>
          <div class="topbar-heading">
            <h1 id="activeViewTitle">Overview</h1>
            <p id="activeViewSubtitle">Monitor WhatsApp link, pair with QR, and dispatch quick messages.</p>
          </div>
        </div>
        <div class="topbar-actions">
          <button id="refreshAllBtn" class="primary" type="button">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
            <span>Refresh All</span>
          </button>
        </div>
      </header>

      <section class="summary-strip" aria-label="Quick status summary">
        <article class="summary-cell">
          <span class="summary-label">WhatsApp</span>
          <span id="summaryStatusValue" class="summary-value">-</span>
          <span class="summary-note">Socket link state</span>
        </article>
        <article class="summary-cell">
          <span class="summary-label">MongoDB</span>
          <span id="summaryMongoValue" class="summary-value">-</span>
          <span class="summary-note">Persistence layer</span>
        </article>
        <article class="summary-cell">
          <span class="summary-label">Uptime</span>
          <span id="summaryUptimeValue" class="summary-value mono">-</span>
          <span class="summary-note">Active process duration</span>
        </article>
        <article class="summary-cell">
          <span class="summary-label">Log Buffer</span>
          <span id="summaryLogsValue" class="summary-value mono">-</span>
          <span class="summary-note">Buffered / capacity</span>
        </article>
      </section>

      <main class="sections">
        <section id="overview" class="panel is-active-view" data-view="overview">
          <div class="grid">
            <article class="card span-4">
              <div class="card-head">
                <div>
                  <h2>Connection State</h2>
                  <p class="card-sub">Live Baileys session diagnostics</p>
                </div>
                <button id="refreshStatusBtn" class="ghost btn-sm" type="button">Refresh</button>
              </div>
              <div class="kv-list">
                <div class="kv-row">
                  <span class="kv-label">Status</span>
                  <span class="kv-value" id="statusValue">-</span>
                </div>
                <div class="kv-row">
                  <span class="kv-label">Connected</span>
                  <span class="kv-value" id="connectedValue">-</span>
                </div>
                <div class="kv-row">
                  <span class="kv-label">QR Ready</span>
                  <span class="kv-value" id="qrValue">-</span>
                </div>
                <div class="kv-row">
                  <span class="kv-label">Bot Account</span>
                  <span class="kv-value mono" id="userValue">-</span>
                </div>
              </div>
            </article>

            <article class="card span-4">
              <div class="card-head">
                <div>
                  <h2>Device Pairing QR</h2>
                  <p class="card-sub">Scan from WhatsApp Linked Devices</p>
                </div>
              </div>
              <div class="qr-box">
                <img id="qrImage" alt="WhatsApp Pairing QR Code" width="240" height="240" />
              </div>
              <p class="meta" id="qrState">Use this only when the bot is disconnected.</p>
              <div class="btn-row">
                <button id="refreshQrBtn" type="button">Refresh QR</button>
                <button id="toggleQrStreamBtn" class="primary" type="button">Start Live QR</button>
              </div>
            </article>

            <article class="card span-4">
              <div class="card-head">
                <div>
                  <h2>Quick Message</h2>
                  <p class="card-sub">Send a test text via /api/send-message</p>
                </div>
              </div>
              <form id="messageForm">
                <div class="field">
                  <label for="messageJid">Target JID or E.164</label>
                  <input id="messageJid" name="jid" placeholder="628123456789@s.whatsapp.net" autocomplete="off" required />
                </div>
                <div class="field">
                  <label for="messageText">Message</label>
                  <textarea id="messageText" name="text" placeholder="Write message content..." required></textarea>
                </div>
                <div class="btn-row">
                  <button class="primary" type="submit">Send Message</button>
                </div>
              </form>
              <p class="meta" id="messageFeedback">Supports individual JIDs, group JIDs (@g.us), or E.164 numbers.</p>
            </article>
          </div>
        </section>

        <section id="operations" class="panel" data-view="operations">
          <div class="panel-bar">
            <div>
              <h2>System &amp; Service Health</h2>
              <p>Runtime memory, database status, active SSE streams, and active configuration snapshot.</p>
            </div>
            <button id="refreshOpsBtn" type="button">Refresh Ops</button>
          </div>
          <div class="grid">
            <article class="card span-4">
              <div class="card-head">
                <h3>Runtime Process</h3>
              </div>
              <div class="kv-list">
                <div class="kv-row">
                  <span class="kv-label">Uptime</span>
                  <span class="kv-value mono" id="opsUptimeValue">-</span>
                </div>
                <div class="kv-row">
                  <span class="kv-label">Process ID</span>
                  <span class="kv-value mono" id="opsPidValue">-</span>
                </div>
                <div class="kv-row">
                  <span class="kv-label">Memory (RSS / Heap)</span>
                  <span class="kv-value mono" id="opsMemoryValue">-</span>
                </div>
                <div class="kv-row">
                  <span class="kv-label">Runtime</span>
                  <span class="kv-value mono" id="opsNodeValue">-</span>
                </div>
              </div>
            </article>

            <article class="card span-4">
              <div class="card-head">
                <h3>Connected Services</h3>
              </div>
              <div class="kv-list">
                <div class="kv-row">
                  <span class="kv-label">MongoDB</span>
                  <span class="kv-value" id="opsMongoValue">-</span>
                </div>
                <div class="kv-row">
                  <span class="kv-label">Active Streams</span>
                  <span class="kv-value mono" id="opsStreamsValue">-</span>
                </div>
                <div class="kv-row">
                  <span class="kv-label">Log Buffer</span>
                  <span class="kv-value mono" id="opsLogBufferValue">-</span>
                </div>
                <div class="kv-row">
                  <span class="kv-label">Bot Status</span>
                  <span class="kv-value" id="opsBotStatusValue">-</span>
                </div>
              </div>
            </article>

            <article class="card span-4">
              <div class="card-head">
                <h3>Active Config Snapshot</h3>
              </div>
              <div class="kv-list">
                <div class="kv-row">
                  <span class="kv-label">Name / Prefix</span>
                  <span class="kv-value" id="opsConfigValue">-</span>
                </div>
                <div class="kv-row">
                  <span class="kv-label">Maintenance Mode</span>
                  <span class="kv-value" id="opsMaintenanceValue">-</span>
                </div>
                <div class="kv-row">
                  <span class="kv-label">Last Updated</span>
                  <span class="kv-value" id="opsUpdatedValue">-</span>
                </div>
                <div class="kv-row">
                  <span class="kv-label">Updated By</span>
                  <span class="kv-value mono" id="opsUpdatedByValue">-</span>
                </div>
              </div>
            </article>
          </div>
        </section>

        <section id="analytics" class="panel" data-view="analytics">
          <div class="grid">
            <article class="card span-7">
              <div class="card-head">
                <div>
                  <h2>Command Usage</h2>
                  <p class="card-sub">Ranked by total invocations</p>
                </div>
                <button id="refreshUsageBtn" class="ghost btn-sm" type="button">Refresh</button>
              </div>
              <div class="toolbar-inline">
                <div class="field grow">
                  <label for="usageSearch">Filter commands</label>
                  <input id="usageSearch" placeholder="Search by command name..." autocomplete="off" />
                </div>
              </div>
              <div class="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Command</th>
                      <th>Calls</th>
                      <th>Users</th>
                      <th>Last Used</th>
                    </tr>
                  </thead>
                  <tbody id="usageTableBody"></tbody>
                </table>
              </div>
              <p class="meta" id="usageMeta">Loading command usage...</p>
            </article>

            <article class="card span-5">
              <div class="card-head">
                <div>
                  <h2>Game Leaderboard</h2>
                  <p class="card-sub">Top player rankings</p>
                </div>
                <button id="refreshLeaderboardBtn" class="ghost btn-sm" type="button">Refresh</button>
              </div>
              <div class="toolbar-inline">
                <div class="field grow">
                  <label for="leaderboardGame">Game</label>
                  <select id="leaderboardGame">
                    <option value="hangman">hangman</option>
                    <option value="rps">rps</option>
                  </select>
                </div>
                <div class="field w-compact">
                  <label for="leaderboardLimit">Rows</label>
                  <input id="leaderboardLimit" type="number" min="1" max="50" value="10" />
                </div>
              </div>
              <div class="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>User</th>
                      <th>Score</th>
                      <th>W/L/D</th>
                      <th>Last Played</th>
                    </tr>
                  </thead>
                  <tbody id="leaderboardBody"></tbody>
                </table>
              </div>
              <p class="meta" id="leaderboardMeta">Select a game to inspect scores.</p>
            </article>
          </div>
        </section>

${ADMIN_CONSOLE_COMMANDS_BODY}

        <section id="configuration" class="panel" data-view="configuration">
          <div class="grid">
            <article class="card span-8">
              <div class="card-head">
                <div>
                  <h2>Bot Configuration</h2>
                  <p class="card-sub">Changes save to MongoDB and apply to the live bot immediately.</p>
                </div>
              </div>
              <form id="configForm">
                <div class="form-grid">
                  <div class="field span-6">
                    <label for="cfgName">Bot Name</label>
                    <input id="cfgName" />
                  </div>
                  <div class="field span-3">
                    <label for="cfgPrefix">Primary Prefix</label>
                    <input id="cfgPrefix" />
                  </div>
                  <div class="field span-3">
                    <label for="cfgAltPrefixes">Alt Prefixes</label>
                    <input id="cfgAltPrefixes" placeholder="/, ." />
                  </div>
                  <div class="field span-6">
                    <label for="cfgMaxSessions">Max Sessions</label>
                    <input id="cfgMaxSessions" type="number" min="1" />
                  </div>
                  <div class="field span-6">
                    <label for="cfgSessionTimeout">Session Timeout (ms)</label>
                    <input id="cfgSessionTimeout" type="number" min="1000" />
                  </div>
                </div>

                <div class="toggle-group">
                  <label class="toggle-row" for="cfgMaintenanceMode">
                    <span class="toggle-copy">
                      <span class="toggle-title">Maintenance Mode</span>
                      <span class="toggle-desc">Pause non-admin commands while performing updates.</span>
                    </span>
                    <input id="cfgMaintenanceMode" class="switch" type="checkbox" />
                  </label>
                  <label class="toggle-row" for="cfgAllowMentionPrefix">
                    <span class="toggle-copy">
                      <span class="toggle-title">Allow Mention Prefix</span>
                      <span class="toggle-desc">Let users trigger AI responses by mentioning the bot in groups.</span>
                    </span>
                    <input id="cfgAllowMentionPrefix" class="switch" type="checkbox" />
                  </label>
                  <label class="toggle-row" for="cfgAllowFromMe">
                    <span class="toggle-copy">
                      <span class="toggle-title">Allow Self Commands</span>
                      <span class="toggle-desc">Process commands sent directly from the bot account itself.</span>
                    </span>
                    <input id="cfgAllowFromMe" class="switch" type="checkbox" />
                  </label>
                  <label class="toggle-row" for="cfgDisableWarning">
                    <span class="toggle-copy">
                      <span class="toggle-title">Suppress Command Warnings</span>
                      <span class="toggle-desc">Silence unknown-command notices in chats.</span>
                    </span>
                    <input id="cfgDisableWarning" class="switch" type="checkbox" />
                  </label>
                </div>

                <div class="btn-row">
                  <button id="saveConfigBtn" class="primary" type="submit">Save Configuration</button>
                  <button id="resetConfigBtn" class="ghost" type="button">Reset to Defaults</button>
                </div>
              </form>
              <p class="meta" id="configFeedback">Sensitive API keys remain protected in environment variables.</p>
            </article>

            <article class="card span-4">
              <div class="card-head">
                <div>
                  <h2>Role Management</h2>
                  <p class="card-sub">Grant or revoke admin, moderator, and VIP access.</p>
                </div>
              </div>
              <form id="roleForm">
                <div class="field">
                  <label for="roleAction">Action</label>
                  <select id="roleAction">
                    <option value="add">Add Role</option>
                    <option value="remove">Remove Role</option>
                  </select>
                </div>
                <div class="field">
                  <label for="roleType">Role</label>
                  <select id="roleType">
                    <option value="admin">admin</option>
                    <option value="moderator">moderator</option>
                    <option value="vip">vip</option>
                  </select>
                </div>
                <div class="field">
                  <label for="roleUserJid">User JID</label>
                  <input id="roleUserJid" placeholder="628123456789@s.whatsapp.net" autocomplete="off" required />
                </div>
                <div class="btn-row">
                  <button class="primary" type="submit">Apply Role Change</button>
                </div>
              </form>
              <p class="meta" id="roleFeedback">Role updates apply immediately without restarting the bot.</p>
            </article>
          </div>
        </section>

        <section id="logs" class="panel" data-view="logs">
          <article class="card">
            <div class="card-head">
              <div>
                <h2>Live Debug Logs</h2>
                <p class="card-sub">Stream real-time events via SSE or search the in-memory ring buffer.</p>
              </div>
              <div class="btn-row">
                <button id="refreshLogsBtn" type="button">Refresh</button>
                <button id="toggleLogStreamBtn" class="primary" type="button">Start Live Logs</button>
              </div>
            </div>

            <div class="logs-toolbar">
              <div class="field w-level">
                <label for="logLevel">Level</label>
                <select id="logLevel">
                  <option value="all">all levels</option>
                  <option value="error">error</option>
                  <option value="warn">warn</option>
                  <option value="info">info</option>
                  <option value="debug">debug</option>
                  <option value="verbose">verbose</option>
                </select>
              </div>
              <div class="field grow">
                <label for="logQuery">Search messages</label>
                <input id="logQuery" placeholder="Press Enter to filter log output..." autocomplete="off" />
              </div>
              <div class="logs-toolbar-right">
                <button id="clearLogViewBtn" class="ghost" type="button">Clear View</button>
                <button id="clearLogBufferBtn" class="ghost danger-text" type="button">Clear Buffer</button>
              </div>
            </div>

            <div id="logsOutput" class="log-shell" role="log" aria-live="polite"></div>
            <p class="meta" id="logsMeta">Live view appends events as they arrive. Ring buffer clears on restart.</p>
          </article>
        </section>
      </main>
    </div>

    <div id="globalNotice" class="notice" role="status" aria-live="polite"></div>
  </div>`;
