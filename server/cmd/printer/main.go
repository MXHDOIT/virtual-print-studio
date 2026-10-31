package main

import (
	"context"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"virtualprinter/server/internal/httpserver"
)

func main() {
	cfg := httpserver.ConfigFromEnv()
	app, err := httpserver.New(cfg)
	if err != nil {
		log.Fatal(err)
	}
	defer app.Close()
	server := &http.Server{Addr: cfg.Addr, Handler: app, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second, WriteTimeout: 10 * time.Second, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 16 << 10}
	stopped := make(chan os.Signal, 1)
	signal.Notify(stopped, os.Interrupt, syscall.SIGTERM)
	defer signal.Stop(stopped)
	go func() {
		<-stopped
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = server.Shutdown(ctx)
		app.Close()
	}()
	log.Printf("打印后台 http://%s/admin.html；直播画面 http://%s/?mode=live&source=server", cfg.Addr, cfg.Addr)
	log.Printf("任务仅保存在内存。抖音回调已配置: %t", cfg.Douyin.Secret != "" && cfg.Douyin.RoomID != "")
	if err := server.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatal(err)
	}
}
