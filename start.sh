#!/bin/bash

# SwellDreams Production Startup Script

# Get script directory
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Read version from version.json
VERSION=$(cat "$SCRIPT_DIR/version.json" | grep '"version"' | sed 's/.*: *"\(.*\)".*/\1/')
NAME=$(cat "$SCRIPT_DIR/version.json" | grep '"name"' | sed 's/.*: *"\(.*\)".*/\1/')
CODENAME=$(cat "$SCRIPT_DIR/version.json" | grep '"codename"' | sed 's/.*: *"\(.*\)".*/\1/')

echo ""
echo "========================================"
echo "  $NAME v$VERSION $CODENAME"
echo "========================================"
echo ""

# Auto-update from git
echo "Checking for updates..."
cd "$SCRIPT_DIR"
# Ensure git has an identity so no operation can fail with "tell me who you are".
git config user.email >/dev/null 2>&1 || git config user.email "swelldreams@localhost"
git config user.name >/dev/null 2>&1 || git config user.name "SwellDreams"
# Snapshot the commit before syncing, so we can skip the (slow) reinstall+rebuild when nothing changed.
BEFORE_HEAD=$(git rev-parse HEAD 2>/dev/null || echo "none")
if [ ! -d ".git" ]; then
    echo "Git repository not found. Setting up..."
    git init
    git config user.email "swelldreams@localhost"
    git config user.name "SwellDreams"
    git remote add origin https://github.com/Airegasm/SwellDreams.git
    git fetch origin release
    git checkout -b release origin/release
    echo "Repository initialized on release branch."
elif ! git remote get-url origin &>/dev/null; then
    echo "No remote configured. Adding origin..."
    git remote add origin https://github.com/Airegasm/SwellDreams.git
    git pull origin release
    echo "Remote added. Pulled from release branch."
else
    # Auto-update SAFELY. Deploy branch is 'release'; a developer checkout may be on its own
    # branch, so we sync whatever branch is checked out (falling back to release for master/main
    # or a detached HEAD). This NEVER uses "git reset --hard" or "git branch -D" — those used to
    # wipe uncommitted work and resurrect the (now-removed) self-referential node_modules symlinks,
    # breaking the build every launch.
    CURRENT_BRANCH=$(git rev-parse --abbrev-ref HEAD 2>/dev/null)
    TRACK_BRANCH="$CURRENT_BRANCH"
    if [ -z "$TRACK_BRANCH" ] || [ "$TRACK_BRANCH" = "HEAD" ] || [ "$TRACK_BRANCH" = "master" ] || [ "$TRACK_BRANCH" = "main" ]; then
        TRACK_BRANCH="release"
    fi
    if git fetch origin "$TRACK_BRANCH" 2>/dev/null; then
        # Edits to the built-in cards/personas (backend/data) don't count: --ff-only below still refuses
        # to overwrite any of them that the update also changes.
        if ! git diff --quiet HEAD -- . ':(exclude)backend/data' 2>/dev/null; then
            # Uncommitted changes to tracked files — never discard them. (build/ and node_modules
            # are gitignored, so a clean deploy checkout still updates normally.)
            echo "Local changes present — skipping auto-update to protect your work. Running current version."
        elif [ "$CURRENT_BRANCH" != "$TRACK_BRANCH" ]; then
            # On master/main or detached: move onto the deploy branch without deleting anything.
            git checkout "$TRACK_BRANCH" 2>/dev/null || git checkout -b "$TRACK_BRANCH" "origin/$TRACK_BRANCH" 2>/dev/null
            git merge --ff-only "origin/$TRACK_BRANCH" 2>/dev/null && echo "Update complete!"
        elif git merge --ff-only "origin/$TRACK_BRANCH" 2>/dev/null; then
            # Fast-forward only: applies new upstream commits, never rewrites history.
            echo "Update complete!"
        else
            echo "Note: '$CURRENT_BRANCH' has local commits not yet on origin — skipping auto-update."
        fi
    else
        echo "Warning: Could not reach git remote. Continuing with local version..."
    fi
fi
echo ""

# Did the sync actually change the code? If HEAD is unchanged (and this isn't a fresh checkout), we can
# skip the npm install + frontend rebuild below — a plain restart shouldn't recompile the whole app.
AFTER_HEAD=$(git rev-parse HEAD 2>/dev/null || echo "none")
if [ "$BEFORE_HEAD" = "$AFTER_HEAD" ] && [ "$BEFORE_HEAD" != "none" ]; then
    SOURCE_CHANGED=0
else
    SOURCE_CHANGED=1
fi

# Re-read version after git pull (may have changed)
VERSION=$(cat "$SCRIPT_DIR/version.json" | grep '"version"' | sed 's/.*: *"\(.*\)".*/\1/')
NAME=$(cat "$SCRIPT_DIR/version.json" | grep '"name"' | sed 's/.*: *"\(.*\)".*/\1/')
CODENAME=$(cat "$SCRIPT_DIR/version.json" | grep '"codename"' | sed 's/.*: *"\(.*\)".*/\1/')

# Function to install Node.js
install_node() {
    echo "Node.js not found. Attempting to install..."

    # Try to detect package manager and install
    if command -v apt-get &> /dev/null; then
        echo "Using apt to install Node.js..."
        sudo apt-get update && sudo apt-get install -y nodejs npm
    elif command -v dnf &> /dev/null; then
        echo "Using dnf to install Node.js..."
        sudo dnf install -y nodejs npm
    elif command -v pacman &> /dev/null; then
        echo "Using pacman to install Node.js..."
        sudo pacman -S --noconfirm nodejs npm
    elif command -v brew &> /dev/null; then
        echo "Using Homebrew to install Node.js..."
        brew install node
    else
        echo "Could not detect package manager. Installing via nvm..."
        curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.39.0/install.sh | bash
        export NVM_DIR="$HOME/.nvm"
        [ -s "$NVM_DIR/nvm.sh" ] && \. "$NVM_DIR/nvm.sh"
        nvm install --lts
    fi

    # Verify installation
    if ! command -v node &> /dev/null; then
        echo "Error: Failed to install Node.js. Please install manually."
        exit 1
    fi
}

# Check if Node.js is installed, install if not
echo "Checking for Node.js..."
if ! command -v node &> /dev/null; then
    install_node
fi
echo "Node.js found: $(node --version)"

# Check Python and install dependencies
echo ""
echo "Checking for Python..."
if ! command -v python3 &> /dev/null; then
    echo "Warning: Python3 not found. Some features (Tapo) will be unavailable."
    echo "Install Python from https://www.python.org/downloads/"
else
    echo "Python found: $(python3 --version)"
    if [ -f "$SCRIPT_DIR/backend/requirements.txt" ]; then
        echo "Installing/updating Python dependencies..."
        pip3 install -q -r "$SCRIPT_DIR/backend/requirements.txt" 2>/dev/null || pip install -q -r "$SCRIPT_DIR/backend/requirements.txt" 2>/dev/null || echo "Warning: Could not install Python dependencies. Some features may not work."
    fi
fi

PID_DIR="$SCRIPT_DIR/.pids"
mkdir -p "$PID_DIR"

# Already running? STOP it first so this restart actually runs the updated backend code. Previously
# this only warned and continued — the new `node server.js` then failed to bind the port, so the OLD
# server kept running and server.js fixes never took effect (only the frontend, served as static
# files, appeared to update). Only ever kills OUR saved PID and only if it's really a server.js
# process, so unrelated node apps are never touched.
if [ -f "$PID_DIR/server.pid" ]; then
    OLD_PID=$(cat "$PID_DIR/server.pid")
    if kill -0 "$OLD_PID" 2>/dev/null && ps -p "$OLD_PID" -o args= 2>/dev/null | grep -q "server.js"; then
        echo "Stopping the previous SwellDreams server (PID $OLD_PID) so this restart runs the updated code..."
        kill "$OLD_PID" 2>/dev/null
        for _ in 1 2 3 4 5; do kill -0 "$OLD_PID" 2>/dev/null || break; sleep 1; done
        kill -9 "$OLD_PID" 2>/dev/null || true
    fi
fi

# Belt-and-braces: the app port may STILL be held by a SwellDreams server that was started
# outside this script (so it isn't in our pid file) — the exact case where the new server used
# to die on a port collision while the banner below still printed "running!". Only a process
# whose command line is a server.js node process is ever touched.
APP_PORT=8889
if command -v lsof &> /dev/null; then
    PORT_PID=$(lsof -t -i :$APP_PORT 2>/dev/null | head -1)
    if [ -n "$PORT_PID" ] && ps -p "$PORT_PID" -o args= 2>/dev/null | grep -q "server.js"; then
        echo "Stopping the SwellDreams server holding port $APP_PORT (PID $PORT_PID, started outside this script)..."
        kill "$PORT_PID" 2>/dev/null
        for _ in 1 2 3 4 5; do kill -0 "$PORT_PID" 2>/dev/null || break; sleep 1; done
        kill -9 "$PORT_PID" 2>/dev/null || true
    fi
fi

# Install/update backend dependencies — only when the code changed or deps are missing.
echo ""
cd "$SCRIPT_DIR/backend"
if [ ! -f "package.json" ]; then
    echo "ERROR: backend/package.json not found!"
    exit 1
fi
if [ "$SOURCE_CHANGED" = "1" ] || [ ! -d "node_modules" ] || [ ! -d "node_modules/express" ]; then
    echo "Installing backend dependencies..."
    npm install
    if [ $? -ne 0 ]; then
        echo "ERROR: Backend npm install failed!"
        exit 1
    fi
else
    echo "Backend dependencies up to date (no update) — skipping."
fi

# Install/update frontend dependencies — only when the code changed or deps are missing.
echo ""
cd "$SCRIPT_DIR/frontend"
if [ ! -f "package.json" ]; then
    echo "ERROR: frontend/package.json not found!"
    exit 1
fi
if [ "$SOURCE_CHANGED" = "1" ] || [ ! -d "node_modules" ] || [ ! -e "node_modules/.bin/react-scripts" ]; then
    echo "Installing frontend dependencies..."
    npm install
    if [ $? -ne 0 ]; then
        echo "ERROR: Frontend npm install failed!"
        exit 1
    fi
else
    echo "Frontend dependencies up to date (no update) — skipping."
fi

# Rebuild the frontend — only when the code changed or a build is missing. A plain restart with no
# update reuses the existing build/ instead of recompiling (the slow part of startup).
echo ""
if [ "$SOURCE_CHANGED" = "1" ] || [ ! -f "$SCRIPT_DIR/frontend/build/index.html" ]; then
    echo "Building frontend for production..."
    rm -rf "$SCRIPT_DIR/frontend/build"
    cd "$SCRIPT_DIR/frontend" && npm run build
    if [ $? -ne 0 ]; then
        echo "ERROR: Frontend build failed!"
        exit 1
    fi
else
    echo "Frontend build up to date (no update) — skipping rebuild."
fi

# Start server
echo ""
echo "Starting SwellDreams server..."
cd "$SCRIPT_DIR/backend"
node server.js &
SERVER_PID=$!
echo $SERVER_PID > "$PID_DIR/server.pid"

# Wait for server to start, then VERIFY it actually did — previously a port collision or a
# startup crash still printed the success banner while the old/stale app kept serving.
sleep 2
if ! kill -0 "$SERVER_PID" 2>/dev/null; then
    echo ""
    echo "ERROR: SwellDreams server failed to start (process exited immediately)."
    echo "Check the output above for the cause (usually a port conflict or a startup crash)."
    rm -f "$PID_DIR/server.pid"
    exit 1
fi

echo ""
echo "========================================"
echo "  $NAME v$VERSION is running!"
echo "  http://localhost:8889"
echo "========================================"
echo ""

# Open browser
echo "Opening browser..."
if command -v xdg-open &> /dev/null; then
    xdg-open "http://localhost:8889" &> /dev/null &
elif command -v open &> /dev/null; then
    open "http://localhost:8889" &> /dev/null &
elif command -v wslview &> /dev/null; then
    wslview "http://localhost:8889" &> /dev/null &
fi

echo "Press Ctrl+C to stop, or run ./stop.sh"

# Cleanup function
cleanup() {
    echo ""
    echo "Stopping SwellDreams..."
    kill $SERVER_PID 2>/dev/null
    rm -f "$PID_DIR/server.pid"
    echo "Stopped."
    exit 0
}

# Handle shutdown
trap cleanup INT TERM

# Wait for processes
wait
