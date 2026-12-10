// Le cœur importe ses fichiers sans extension (comme le chargeur de Claude Code le permet) ; Node, lui, veut
// l'extension. Ce crochet essaie « .ts » quand un import relatif sans extension est introuvable.
export async function resolve(specifier, context, next) {
  try {
    return await next(specifier, context)
  } catch (err) {
    if (err?.code !== 'ERR_MODULE_NOT_FOUND' || !specifier.startsWith('.') || /\.\w+$/.test(specifier)) throw err
    return next(`${specifier}.ts`, context)
  }
}
