#!/bin/bash
# Double-click to start the aicrazed admin panel (it opens in your browser).
cd "$(dirname "$0")" || exit 1
python3 -m admin
