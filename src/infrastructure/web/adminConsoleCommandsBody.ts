export const ADMIN_CONSOLE_COMMANDS_BODY = `        <section id="commands" class="panel" data-view="commands">
          <article class="card">
            <div class="card-head">
              <div>
                <h2>Command Registry</h2>
                <p class="card-sub">Create data-only custom commands, override built-in limits, or disable commands live.</p>
              </div>
              <div class="commands-toolbar-actions">
                <button id="refreshCommandsBtn" type="button">Refresh</button>
                <button id="newCommandBtn" class="primary" type="button">+ New Command</button>
              </div>
            </div>

            <div class="commands-toolbar">
              <div class="field commands-toolbar-search">
                <label for="commandSearch">Search commands</label>
                <input id="commandSearch" placeholder="Filter by name, alias, or description..." autocomplete="off" />
              </div>
              <div class="field">
                <label for="commandSourceFilter">Source</label>
                <select id="commandSourceFilter">
                  <option value="all">all sources</option>
                  <option value="builtin">built-in</option>
                  <option value="custom">custom</option>
                </select>
              </div>
              <div class="field">
                <label for="commandStatusFilter">Status</label>
                <select id="commandStatusFilter">
                  <option value="all">all statuses</option>
                  <option value="enabled">enabled</option>
                  <option value="disabled">disabled</option>
                </select>
              </div>
            </div>

            <div class="table-wrap commands-table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Command</th>
                    <th>Source</th>
                    <th>Status</th>
                    <th>Description</th>
                    <th>Updated</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody id="commandsTableBody"></tbody>
              </table>
            </div>
            <p class="meta" id="commandsMeta">Loading command registry...</p>
          </article>

          <div id="commandFormPanel" class="commands-form-panel" role="dialog" aria-modal="true" aria-labelledby="commandFormTitle" hidden>
            <div class="commands-drawer-backdrop" data-close-command-drawer="true"></div>
            <div class="commands-drawer-sheet">
              <div class="commands-drawer-head">
                <div>
                  <h2 id="commandFormTitle">New command</h2>
                  <p class="card-sub">Data-only text templates; saved changes apply immediately without executing code.</p>
                </div>
                <button id="closeCommandDrawerBtn" class="icon-btn" type="button" aria-label="Close command editor">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12"/></svg>
                </button>
              </div>

              <form id="commandForm" class="commands-form-grid">
                <div class="field">
                  <label for="cmdName">Name</label>
                  <input id="cmdName" name="name" placeholder="halo" autocomplete="off" />
                </div>
                <div class="field">
                  <label for="cmdAliases">Aliases</label>
                  <input id="cmdAliases" name="aliases" placeholder="hi, hey" autocomplete="off" />
                </div>
                <div class="field commands-field-wide">
                  <label for="cmdDescription">Description</label>
                  <input id="cmdDescription" name="description" placeholder="Short summary shown in !help" />
                </div>
                <div class="field">
                  <label for="cmdCategory">Category</label>
                  <select id="cmdCategory" name="category">
                    <option value="general">general</option>
                    <option value="utility">utility</option>
                  </select>
                </div>
                <div class="field">
                  <label for="cmdRequiredRoles">Required Roles</label>
                  <input id="cmdRequiredRoles" name="requiredRoles" placeholder="admin, moderator, vip" />
                </div>
                <div class="field">
                  <label for="cmdCooldown">Cooldown (ms)</label>
                  <input id="cmdCooldown" name="cooldown" type="number" min="0" max="86400000" placeholder="0" />
                </div>
                <div class="field">
                  <label for="cmdMaxUses">Max Uses</label>
                  <input id="cmdMaxUses" name="maxUses" type="number" min="1" max="1000" placeholder="1000" />
                </div>
                <div class="field commands-field-wide">
                  <label for="cmdResponse">Response Template</label>
                  <textarea id="cmdResponse" name="response" placeholder="Halo {{args}}!"></textarea>
                  <p class="meta commands-cheatsheet">Placeholders: <span class="mono">{{args}}</span>, <span class="mono">{{arg1}}</span>..<span class="mono">{{arg9}}</span>, <span class="mono">{{user}}</span>, <span class="mono">{{chat}}</span>, <span class="mono">{{prefix}}</span>, <span class="mono">{{botname}}</span>, <span class="mono">{{date}}</span>, <span class="mono">{{time}}</span>, <span class="mono">{{command}}</span> (1-4096 chars).</p>
                </div>
                <div class="field commands-field-wide">
                  <label for="cmdHelpText">Help Text</label>
                  <textarea id="cmdHelpText" name="helpText" placeholder="Optional extended help text (max 2000 chars)."></textarea>
                </div>
                <div class="field commands-field-wide">
                  <label for="cmdDisabledReason">Disabled Reason</label>
                  <input id="cmdDisabledReason" name="disabledReason" placeholder="Message shown when the command is disabled" />
                </div>
                <div class="field inline-toggle">
                  <label class="toggle-row compact" for="cmdEnabled">
                    <span class="toggle-title">Enabled</span>
                    <input id="cmdEnabled" class="switch" name="enabled" type="checkbox" checked />
                  </label>
                </div>
                <div class="field inline-toggle">
                  <label class="toggle-row compact" for="cmdVipOnly">
                    <span class="toggle-title">VIP Only</span>
                    <input id="cmdVipOnly" class="switch" name="vipOnly" type="checkbox" />
                  </label>
                </div>

                <p class="meta commands-field-wide" id="cmdFormFeedback">Name, response, and category apply to custom commands; other fields override built-in defaults.</p>

                <div class="btn-row commands-field-wide commands-drawer-actions">
                  <button id="cancelCommandBtn" class="ghost" type="button">Cancel</button>
                  <button id="saveCommandBtn" class="primary" type="submit">Save Command</button>
                </div>
              </form>
            </div>
          </div>
        </section>`;
