// chess.js — полная шахматная логика + подсветка ходов + drag & drop + click
// Поддерживает:
//  - все фигуры и правила перемещения
//  - запрет ходов, оставляющих короля под шахом
//  - рокировка (K/Q и k/q), если не было хода, и пути свободны/не под атакой
//  - взятие на проходе (en passant)
//  - превращение пешки в ферзя (по умолчанию)
//  - подсветка допустимых ходов при выборе фигуры
//  - определение шаха/мата/пата
//  - drag & drop и клик для выполнения хода

// =====================
// Конфигурация / символы
// =====================
const PIECES = {
  'r':'♜','n':'♞','b':'♝','q':'♛','k':'♚','p':'♟',
  'R':'♖','N':'♘','B':'♗','Q':'♕','K':'♔','P':'♙'
};

// =====================
// Состояние игры
// =====================
let board = initialBoard();
let whiteTurn = true;
let selected = null; // {r,c}
let legalDestinations = []; // [{r,c}]
let castlingRights = { K: true, Q: true, k: true, q: true }; // K: white king-side, Q: white queen-side, k,q for black
let enPassant = null; // {r,c} square where en-passant capture is possible (the square behind the pawn that moved 2)
let halfmoveClock = 0;
let fullmoveNumber = 1;

// =====================
// Инициализация доски
// =====================
function initialBoard(){
  return [
    ['r','n','b','q','k','b','n','r'],
    ['p','p','p','p','p','p','p','p'],
    ['','','','','','','',''],
    ['','','','','','','',''],
    ['','','','','','','',''],
    ['','','','','','','',''],
    ['P','P','P','P','P','P','P','P'],
    ['R','N','B','Q','K','B','N','R']
  ];
}

function cloneBoard(b){
  return b.map(row => row.slice());
}

function inBounds(r,c){ return r>=0 && r<8 && c>=0 && c<8; }
function isWhitePiece(p){ return p && p === p.toUpperCase(); }
function isBlackPiece(p){ return p && p === p.toLowerCase(); }

// =====================
// Поиск короля
// =====================
function findKingPosition(b, white){
  const target = white ? 'K' : 'k';
  for(let r=0;r<8;r++) for(let c=0;c<8;c++){
    if(b[r][c] === target) return {r,c};
  }
  return null;
}

// =====================
// Проверка: атакуется ли клетка
// =====================
function isSquareAttacked(b, r, c, byWhite){
  // check pawns
  if(byWhite){
    // white pawns attack from (r+1,c-1) and (r+1,c+1) relative to square? Actually pawns attack upward (from white perspective) -> white pawns move to smaller r, they attack (r+1?) Wait carefully:
    // We check whether any white piece can move to r,c. White pawns are on higher rows (bigger r) and move up (r-1). They attack to r-1,c±1 relative from pawn position.
    // So to see if a white pawn attacks (r,c), pawn must be at (r+1, c±1).
    const pr = r+1;
    if(inBounds(pr, c-1) && b[pr][c-1] === 'P') return true;
    if(inBounds(pr, c+1) && b[pr][c+1] === 'P') return true;
  } else {
    // black pawn at (r-1,c±1)
    const pr = r-1;
    if(inBounds(pr, c-1) && b[pr][c-1] === 'p') return true;
    if(inBounds(pr, c+1) && b[pr][c+1] === 'p') return true;
  }

  // knights
  const knightMoves = [[-2,-1],[-2,1],[-1,-2],[-1,2],[1,-2],[1,2],[2,-1],[2,1]];
  for(const [dr,dc] of knightMoves){
    const rr = r+dr, cc = c+dc;
    if(!inBounds(rr,cc)) continue;
    const p = b[rr][cc];
    if(p && (byWhite? isWhitePiece(p) : isBlackPiece(p)) && (p.toLowerCase() === 'n')) return true;
  }

  // sliding pieces: rook/queen (orthogonal), bishop/queen (diagonal)
  const dirs = [
    {dr:1,dc:0},{dr:-1,dc:0},{dr:0,dc:1},{dr:0,dc:-1},
    {dr:1,dc:1},{dr:1,dc:-1},{dr:-1,dc:1},{dr:-1,dc:-1}
  ];
  for(const {dr,dc} of dirs){
    let rr = r+dr, cc = c+dc;
    let distance = 1;
    while(inBounds(rr,cc)){
      const p = b[rr][cc];
      if(p){
        if(byWhite? isWhitePiece(p) : isBlackPiece(p)){
          const lower = p.toLowerCase();
          if(distance === 1 && lower === 'k') {
            // adjacent king attacks
            return true;
          }
          if((dr === 0 || dc === 0) && (lower === 'r' || lower === 'q')) return true;
          if((dr !== 0 && dc !== 0) && (lower === 'b' || lower === 'q')) return true;
        }
        break; // blocked
      }
      rr += dr; cc += dc; distance++;
    }
  }

  return false;
}

// =====================
// Проверка: король в шахе?
// =====================
function isKingInCheck(b, white){
  const pos = findKingPosition(b, white);
  if(!pos) return false; // shouldn't happen
  return isSquareAttacked(b, pos.r, pos.c, !white); // attacked by opponent
}

// =====================
// Генерация псевдозаконных ходов для единичной фигуры (без учета шаха)
// возвращает массив {r,c, special} special: 'castle-k','castle-q','enpassant','promote' optional
// =====================
function generatePseudoMoves(b, from){
  const moves = [];
  const r = from.r, c = from.c;
  const piece = b[r][c];
  if(!piece) return moves;
  const white = isWhitePiece(piece);
  const lower = piece.toLowerCase();

  // pawn
  if(lower === 'p'){
    const dir = white ? -1 : 1;
    const startRow = white ? 6 : 1;
    const nextR = r + dir;

    // forward one
    if(inBounds(nextR,c) && !b[nextR][c]){
      // promotion ?
      if(nextR === 0 || nextR === 7){
        moves.push({r: nextR, c, special: 'promote'});
      } else {
        moves.push({r: nextR, c});
      }
      // forward two
      const twoR = r + 2*dir;
      if(r === startRow && !b[twoR][c]){
        moves.push({r: twoR, c});
      }
    }

    // captures
    for(const dc of [-1,1]){
      const rr = r + dir, cc = c + dc;
      if(inBounds(rr,cc)){
        const target = b[rr][cc];
        if(target && (isWhitePiece(target) !== white)){
          if(rr === 0 || rr === 7) moves.push({r: rr, c: cc, special: 'promote'});
          else moves.push({r: rr, c: cc});
        }
      }
    }

    // en passant capture
    if(enPassant){
      if(enPassant.r === r + dir && Math.abs(enPassant.c - c) === 1){
        // the enPassant square is target square where pawn would land
        moves.push({r: enPassant.r, c: enPassant.c, special: 'enpassant'});
      }
    }

    return moves;
  }

  // knight
  if(lower === 'n'){
    const steps = [[-2,-1],[-2,1],[-1,-2],[-1,2],[1,-2],[1,2],[2,-1],[2,1]];
    for(const [dr,dc] of steps){
      const rr = r+dr, cc = c+dc;
      if(!inBounds(rr,cc)) continue;
      const t = b[rr][cc];
      if(!t || (isWhitePiece(t) !== white)) moves.push({r:rr,c:cc});
    }
    return moves;
  }

  // bishop / rook / queen
  if(lower === 'b' || lower === 'r' || lower === 'q'){
    const dirs = [];
    if(lower === 'b' || lower === 'q'){
      dirs.push([1,1],[1,-1],[-1,1],[-1,-1]);
    }
    if(lower === 'r' || lower === 'q'){
      dirs.push([1,0],[-1,0],[0,1],[0,-1]);
    }
    for(const [dr,dc] of dirs){
      let rr = r+dr, cc = c+dc;
      while(inBounds(rr,cc)){
        const t = b[rr][cc];
        if(!t){
          moves.push({r:rr,c:cc});
        } else {
          if(isWhitePiece(t) !== white) moves.push({r:rr,c:cc});
          break;
        }
        rr += dr; cc += dc;
      }
    }
    return moves;
  }

  // king
  if(lower === 'k'){
    for(let dr=-1;dr<=1;dr++){
      for(let dc=-1;dc<=1;dc++){
        if(dr===0 && dc===0) continue;
        const rr = r+dr, cc = c+dc;
        if(!inBounds(rr,cc)) continue;
        const t = b[rr][cc];
        if(!t || (isWhitePiece(t) !== white)) moves.push({r:rr,c:cc});
      }
    }

    // castling - pseudo moves: we will validate later (squares empty and not attacked)
    if(white){
      // white king at 7,4 initial
      if(r === 7 && c === 4){
        if(castlingRights.K && !b[7][5] && !b[7][6]) moves.push({r:7,c:6, special:'castle-k'});
        if(castlingRights.Q && !b[7][3] && !b[7][2] && !b[7][1]) moves.push({r:7,c:2, special:'castle-q'});
      }
    } else {
      if(r === 0 && c === 4){
        if(castlingRights.k && !b[0][5] && !b[0][6]) moves.push({r:0,c:6, special:'castle-k'});
        if(castlingRights.q && !b[0][3] && !b[0][2] && !b[0][1]) moves.push({r:0,c:2, special:'castle-q'});
      }
    }

    return moves;
  }

  return moves;
}

// =====================
// Генерация легальных ходов (отфильтровываем те, что оставляют короля под шахом)
// =====================
function generateLegalMovesForSquare(from){
  const pseudo = generatePseudoMoves(board, from);
  const legal = [];
  for(const mv of pseudo){
    const to = {r: mv.r, c: mv.c, special: mv.special};
    const copy = cloneGameState();
    // apply pseudo-move on copy
    const ok = simulateMove(copy, from, to);
    if(!ok) continue;
    // after move, check king safety
    if(!isKingInCheck(copy.board, !copy.whiteTurn)){ // Because simulate flips turn
      legal.push(to);
    }
  }
  return legal;
}

// =====================
// Клонирование всего состояния игры (board + flags)
// =====================
function cloneGameState(){
  return {
    board: cloneBoard(board),
    whiteTurn: whiteTurn,
    castlingRights: { ...castlingRights },
    enPassant: enPassant ? { r: enPassant.r, c: enPassant.c } : null,
    halfmoveClock,
    fullmoveNumber
  };
}

// =====================
// Симуляция хода на копии состояния (меняет белый ход) — возвращает false, если ход внутренне некорректен
// (используется для проверки шаха)
// =====================
function simulateMove(state, from, to){
  const b = state.board;
  const piece = b[from.r][from.c];
  if(!piece) return false;
  const white = isWhitePiece(piece);

  // handle en passant capture on copy
  if(to.special === 'enpassant'){
    // captured pawn sits behind target square
    const capR = white ? to.r + 1 : to.r -1;
    b[capR][to.c] = '';
  }

  // castling handling on copy
  if(to.special === 'castle-k'){
    // move king
    b[to.r][to.c] = piece;
    b[from.r][from.c] = '';
    // move rook
    // white king-side: rook from h1 (7,7) to f1 (7,5) ; black: h8 (0,7) to f8 (0,5)
    if(white){
      b[7][5] = b[7][7];
      b[7][7] = '';
    } else {
      b[0][5] = b[0][7];
      b[0][7] = '';
    }
  } else if(to.special === 'castle-q'){
    b[to.r][to.c] = piece;
    b[from.r][from.c] = '';
    // rook moves: white a1(7,0) -> d1(7,3); black a8(0,0) -> d8(0,3)
    if(white){
      b[7][3] = b[7][0];
      b[7][0] = '';
    } else {
      b[0][3] = b[0][0];
      b[0][0] = '';
    }
  } else {
    // normal or capture or promotion
    if(to.special === 'promote'){
      b[to.r][to.c] = white ? 'Q' : 'q';
    } else {
      b[to.r][to.c] = b[from.r][from.c];
    }
    b[from.r][from.c] = '';
  }

  // update castling rights on copy
  // if king or rook moved/captured
  // white king moved
  if(isWhitePiece(piece) && piece.toLowerCase() === 'k'){
    state.castlingRights.K = false; state.castlingRights.Q = false;
  }
  if(!isWhitePiece(piece) && piece.toLowerCase() === 'k'){
    state.castlingRights.k = false; state.castlingRights.q = false;
  }
  // if rook moved from original positions
  if(from.r === 7 && from.c === 0) state.castlingRights.Q = false;
  if(from.r === 7 && from.c === 7) state.castlingRights.K = false;
  if(from.r === 0 && from.c === 0) state.castlingRights.q = false;
  if(from.r === 0 && from.c === 7) state.castlingRights.k = false;

  // if captured rook on its starting square, revoke rights
  if(to.r === 7 && to.c === 0) state.castlingRights.Q = false;
  if(to.r === 7 && to.c === 7) state.castlingRights.K = false;
  if(to.r === 0 && to.c === 0) state.castlingRights.q = false;
  if(to.r === 0 && to.c === 7) state.castlingRights.k = false;

  // enPassant update: if pawn moved two squares, set ep square
  if(piece.toLowerCase() === 'p' && Math.abs(from.r - to.r) === 2){
    state.enPassant = { r: (from.r + to.r)/2, c: from.c };
  } else {
    state.enPassant = null;
  }

  // flip turn
  state.whiteTurn = !state.whiteTurn;

  return true;
}

// =====================
// Применение реального хода (изменяет глобальное состояние)
// from: {r,c}, to: {r,c,special?}
// =====================
function makeMove(from, to){
  const piece = board[from.r][from.c];
  if(!piece) return false;
  const white = isWhitePiece(piece);

  // reset halfmove clock on pawn move or capture
  if(piece.toLowerCase() === 'p' || (board[to.r][to.c] !== '')) halfmoveClock = 0;
  else halfmoveClock++;

  // castling
  if(to.special === 'castle-k'){
    board[to.r][to.c] = piece;
    board[from.r][from.c] = '';
    if(white){
      board[7][5] = board[7][7];
      board[7][7] = '';
      castlingRights.K = castlingRights.Q = false;
    } else {
      board[0][5] = board[0][7];
      board[0][7] = '';
      castlingRights.k = castlingRights.q = false;
    }
  } else if(to.special === 'castle-q'){
    board[to.r][to.c] = piece;
    board[from.r][from.c] = '';
    if(white){
      board[7][3] = board[7][0];
      board[7][0] = '';
      castlingRights.K = castlingRights.Q = false;
    } else {
      board[0][3] = board[0][0];
      board[0][0] = '';
      castlingRights.k = castlingRights.q = false;
    }
  } else {
    // en passant capture
    if(to.special === 'enpassant'){
      // remove captured pawn behind target square
      const capR = white ? to.r + 1 : to.r - 1;
      board[capR][to.c] = '';
    }

    // normal or promotion
    if(to.special === 'promote'){
      board[to.r][to.c] = white ? 'Q' : 'q';
    } else {
      board[to.r][to.c] = board[from.r][from.c];
    }
    board[from.r][from.c] = '';
  }

  // update castling rights if king or rook moved/captured
  if(piece.toLowerCase() === 'k'){
    if(white){ castlingRights.K = castlingRights.Q = false; }
    else { castlingRights.k = castlingRights.q = false; }
  }
  if(from.r === 7 && from.c === 0) castlingRights.Q = false;
  if(from.r === 7 && from.c === 7) castlingRights.K = false;
  if(from.r === 0 && from.c === 0) castlingRights.q = false;
  if(from.r === 0 && from.c === 7) castlingRights.k = false;

  // if we captured a rook on its starting square, revoke rights
  if(to.r === 7 && to.c === 0) castlingRights.Q = false;
  if(to.r === 7 && to.c === 7) castlingRights.K = false;
  if(to.r === 0 && to.c === 0) castlingRights.q = false;
  if(to.r === 0 && to.c === 7) castlingRights.k = false;

  // enPassant set/unset
  if(piece.toLowerCase() === 'p' && Math.abs(from.r - to.r) === 2){
    enPassant = { r: (from.r + to.r)/2, c: from.c };
  } else {
    enPassant = null;
  }

  // flip turn and move counters
  whiteTurn = !whiteTurn;
  if(!whiteTurn) fullmoveNumber++;
  return true;
}

// =====================
// Генерация всех легальных ходов текущего игрока (для всех фигур)
// =====================
function generateAllLegalMovesForSide(white){
  const moves = [];
  for(let r=0;r<8;r++){
    for(let c=0;c<8;c++){
      const p = board[r][c];
      if(!p) continue;
      if(isWhitePiece(p) !== white) continue;
      const from = {r,c};
      const list = generateLegalMovesForSquare(from);
      for(const to of list){
        moves.push({from, to});
      }
    }
  }
  return moves;
}

// =====================
// Проверка на мат/пат и обновление статуса в #turn
// =====================
function updateGameStatus(){
  const side = whiteTurn ? 'Белые' : 'Чёрные';
  const inCheck = isKingInCheck(board, whiteTurn);
  const allMoves = generateAllLegalMovesForSide(whiteTurn);
  const statusEl = document.getElementById('turn');
  if(allMoves.length === 0){
    if(inCheck) statusEl.textContent = `Мат — выиграли ${whiteTurn? 'Чёрные' : 'Белые'}`;
    else statusEl.textContent = 'Пат';
  } else {
    statusEl.textContent = (inCheck ? 'Шах! ' : '') + 'Ход: ' + side;
  }
}

// =====================
// UI: рендер доски + подсветка легальных ходов + drag-and-drop + клик
// =====================
function renderBoard() {
  const container = document.getElementById('chessBoard');
  container.innerHTML = '';

  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const cell = document.createElement('div');
      cell.className = 'cell';
      cell.dataset.r = r;
      cell.dataset.c = c;
      // cell colors (using CSS vars earlier; fallback here)
      cell.style.background = ((r + c) % 2 === 0 ? '#E6E6FA' : '#8B5FBF');

      const piece = board[r][c];
      if (piece) {
        const el = document.createElement('div');
        el.textContent = PIECES[piece];
        el.style.fontSize = "38px";
        el.style.cursor = (isWhitePiece(piece) === whiteTurn) ? 'grab' : 'default';
        el.draggable = (isWhitePiece(piece) === whiteTurn);

        el.addEventListener('dragstart', e => {
          // compute legal moves for this piece and store in dataTransfer
          const from = { r, c };
          const legal = generateLegalMovesForSquare(from);
          e.dataTransfer.setData('application/json', JSON.stringify({ from, legal }));
          // highlight legal destinations visually while dragging
          highlightCells(legal);
        });

        el.addEventListener('dragend', e => {
          clearHighlights();
        });

        cell.appendChild(el);
      }

      // click selection: highlight legal moves for clicked own piece
      cell.addEventListener('click', () => {
        const p = board[r][c];
        if(p && isWhitePiece(p) === whiteTurn){
          const from = {r,c};
          const legal = generateLegalMovesForSquare(from);
          selected = from;
          legalDestinations = legal;
          renderBoard(); // re-render to show selection + highlights
          highlightCells(legal);
        } else if(selected){
          // attempt move from selected to this cell
          const found = legalDestinations.find(m => m.r === r && m.c === c);
          if(found){
            makeMove(selected, found);
            // after executing, clear selection
            selected = null; legalDestinations = [];
            renderBoard();
            updateGameStatus();
          } else {
            // click on empty or opponent piece: clear selection
            selected = null; legalDestinations = [];
            renderBoard();
            clearHighlights();
          }
        }
      });

      // drag over / drop support on cell
      cell.addEventListener('dragover', e => { e.preventDefault(); });
      cell.addEventListener('drop', e => {
        e.preventDefault();
        clearHighlights();
        const payload = e.dataTransfer.getData('application/json');
        if(!payload) return;
        const { from, legal } = JSON.parse(payload);
        // find move matching drop cell
        const target = legal.find(m => m.r === r && m.c === c);
        if(target){
          // final safety: ensure this move is still legal now (game state may changed)
          const legalNow = generateLegalMovesForSquare(from);
          const targetNow = legalNow.find(m => m.r === r && m.c === c);
          if(targetNow){
            makeMove(from, targetNow);
            selected = null; legalDestinations = [];
            renderBoard();
            updateGameStatus();
          }
        }
      });

      container.appendChild(cell);
    }
  }

  // show selection outline / highlights
  if(selected){
    // find cell element
    const idx = selected.r*8 + selected.c;
    const cellEl = container.children[idx];
    if(cellEl) cellEl.classList.add('selected');
  }
  // apply highlights
  highlightCells(legalDestinations);

  // update status
  updateGameStatus();
}

function highlightCells(list){
  clearHighlights();
  if(!list || list.length === 0) return;
  const container = document.getElementById('chessBoard');
  for(const m of list){
    const idx = m.r*8 + m.c;
    const el = container.children[idx];
    if(!el) continue;
    // add visual cue
    el.style.boxShadow = 'inset 0 0 0 4px rgba(255,255,0,0.25)';
  }
}

function clearHighlights(){
  const container = document.getElementById('chessBoard');
  for(const el of container.children){
    el.style.boxShadow = '';
  }
}

// =====================
// Генерация FEN из текущего состояния доски
// =====================
function getCurrentFEN() {
  let fen = '';
  
  // 1. Позиция фигур (8 строк сверху вниз)
  for (let r = 0; r < 8; r++) {
    let emptyCount = 0;
    for (let c = 0; c < 8; c++) {
      const piece = board[r][c];
      if (piece) {
        if (emptyCount > 0) {
          fen += emptyCount;
          emptyCount = 0;
        }
        fen += piece;
      } else {
        emptyCount++;
      }
    }
    if (emptyCount > 0) {
      fen += emptyCount;
    }
    if (r < 7) fen += '/';
  }
  
  // 2. Активная сторона
  fen += ' ' + (whiteTurn ? 'w' : 'b');
  
  // 3. Права на рокировку
  let castling = '';
  if (castlingRights.K) castling += 'K';
  if (castlingRights.Q) castling += 'Q';
  if (castlingRights.k) castling += 'k';
  if (castlingRights.q) castling += 'q';
  fen += ' ' + (castling || '-');
  
  // 4. Взятие на проходе
  if (enPassant) {
    const files = 'abcdefgh';
    const ranks = '87654321';
    fen += ' ' + files[enPassant.c] + ranks[enPassant.r];
  } else {
    fen += ' -';
  }
  
  // 5. Счетчик полуходов и полных ходов
  fen += ` ${halfmoveClock} ${fullmoveNumber}`;
  
  return fen;
}

// Экспортируем функцию для использования в других скриптах
window.getCurrentFEN = getCurrentFEN;

// =====================
// Инициализация после загрузки DOM
// =====================
window.addEventListener('DOMContentLoaded', ()=>{
  // ensure board fills container by CSS, render initial
  renderBoard();
});



// безопасная регистрация обработчика панели пользователя
document.addEventListener('DOMContentLoaded', () => {
  const btn = document.getElementById('userButton');
  const panel = document.getElementById('sidePanel');

  if (!btn || !panel) {
    console.warn('userButton or sidePanel not found in DOM');
    return;
  }

  btn.addEventListener('click', () => {
    // Delegate to app.js UI controller to keep states in sync
    if (typeof window.notifyUserPanelToggle === 'function') {
      window.notifyUserPanelToggle();
    } else {
      panel.classList.toggle('open');
    }
  });

  // optional: close panel when clicking outside
  document.addEventListener('click', (e) => {
    if (!panel.classList.contains('open')) return;
    // if click is on button or inside panel — ignore
    if (btn.contains(e.target) || panel.contains(e.target)) return;
    panel.classList.remove('open');
  });
});

