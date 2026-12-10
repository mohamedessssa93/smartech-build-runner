import http.server, os, sys, mimetypes, urllib.parse
ROOT=sys.argv[1]; PORT=int(sys.argv[2])
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        p=urllib.parse.unquote(self.path.split('?')[0])
        f=os.path.join(ROOT,p.lstrip('/'))
        if os.path.isdir(f): f=os.path.join(f,'index.html')
        if not os.path.isfile(f): f=os.path.join(ROOT,'index.html')   # Pages SPA fallback
        d=open(f,'rb').read()
        ct=mimetypes.guess_type(f)[0] or 'application/octet-stream'
        self.send_response(200); self.send_header('Content-Type',ct); self.send_header('Content-Length',str(len(d))); self.end_headers(); self.wfile.write(d)
    def log_message(self,*a): pass
http.server.ThreadingHTTPServer(('127.0.0.1',PORT),H).serve_forever()
