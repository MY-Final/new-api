package router

import (
	"github.com/QuantumNous/new-api/controller"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/gin-gonic/gin"
)

// Only this registration and the dedicated scope declarations attach the
// optional monitor to the management API. It has no relay routes.
func registerGroupProbes(read, operate *gin.RouterGroup) {
	const path = "/group-probes"
	read.GET(path, controller.GetGroupProbes)
	operate.PUT(path, middleware.UserCriticalRateLimit("group-probe-settings"), controller.UpdateGroupProbes)
	operate.POST(path+"/run", middleware.UserCriticalRateLimit("group-probe"), controller.RunGroupProbe)
	operate.POST(path+"/clear", middleware.UserCriticalRateLimit("group-probe-history"), controller.ClearGroupProbes)
}
