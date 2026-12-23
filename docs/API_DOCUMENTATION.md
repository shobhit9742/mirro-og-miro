# API

Enable EVAL_ENABLED=true for POST /api/eval/session. It returns board_id, owner_token, editor_token, commenter_token and viewer_token. GET /api/boards/{board_id}/objects returns an objects array. POST on the same URL creates a sticky, rect, ellipse, text, connector or frame with x, y, w, h and text, returning id. PATCH /api/boards/{board_id}/objects/{id} updates supplied fields. Use Authorization: Bearer <token> for board operations. Owner and editor can write objects. Commenter and viewer can read objects. Commenter can post object comments, along with owner and editor.

The browser also uses /api/auth/register, /api/auth/login, /api/workspaces, /api/boards, and board-scoped access, shares, members, history, restore, comments and jobs. It connects to /sync/{board_id} and sends an authentication message before board state is made available.
