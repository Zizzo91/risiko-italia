#!/bin/bash
# Risiko Italia — anteprima locale. Apre il browser su http://localhost:8762
cd "$(dirname "$0")" || exit 1
PORT=8762
echo "Risiko Italia → http://localhost:$PORT"
( sleep 1 && open "http://localhost:$PORT" ) &
python3 -m http.server "$PORT"
