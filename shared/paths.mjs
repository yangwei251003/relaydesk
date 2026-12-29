// Apply the same baseline to project browsers, attachment import, Git previews,
// command arguments and the companion's bounded file tools.
export const sensitive =
  /^(?:\.git|\.env(?:\..*)?|\.npmrc|\.netrc|\.pypirc|\.ssh|\.aws|\.gnupg|\.codex|\.config|\.kube|\.docker|\.azure|\.pki|\.gitconfig|\.git-credentials|\.authinfo|\.htpasswd|\.direnv|\.bash_history|\.zsh_history|.*\.(?:pem|pfx|p12|key|dpapi|kdbx|p8|jks|ppk)|auth\.json|id_(?:rsa|dsa|ed25519|ecdsa)|credentials(?:\.json)?|secrets?(?:\..*)?|connection\.json|devices\.sqlite(?:-.*)?|open(?:-pair)?\.html|\.relaydesk-recovery|node_modules|\.venv|__pycache__|\.next|desktop\.ini|thumbs\.db)$/i
export const invalidName =
  /[\\:\x00-\x1f\x7f*?"<>|\u202a-\u202e\u2066-\u2069]|[ .]$|^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i
