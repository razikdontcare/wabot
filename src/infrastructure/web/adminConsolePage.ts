import { ADMIN_CONSOLE_BODY } from "./adminConsoleBody.js";

export function renderAdminConsoleHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Nexa Admin Console</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,500;9..144,600;9..144,700&family=JetBrains+Mono:wght@400;500;600&family=Manrope:wght@400;500;600;700&display=swap" rel="stylesheet" />
  <script>(function(){try{var t=localStorage.getItem('admin-console-theme');if(t==='dark'||(!t&&window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches)){document.documentElement.setAttribute('data-theme','dark');}}catch(e){}})();</script>
  <link rel="stylesheet" href="/admin/styles.css" />
</head>
<body>
${ADMIN_CONSOLE_BODY}
  <script src="/admin/app.js" defer></script>
  <script src="/admin/commands.js" defer></script>
</body>
</html>`;
}
