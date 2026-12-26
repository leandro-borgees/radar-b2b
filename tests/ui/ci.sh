#!/usr/bin/env bash
# Verificador de tela com Supabase FALSO: build, todas as telas, acessibilidade e formulários.
# Sai com erro em regressão crítica. Não é homologação: nenhum serviço real é chamado.
set -euo pipefail
cd "$(dirname "$0")/../.."
. tests/ui/env.sh
npm run build
UI_SCRIPT=tests/ui/a11y.ts,tests/ui/flows.ts npx tsx tests/ui/crawl.ts
