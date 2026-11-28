// 平台操作日志：统一记录关键动作，供设置页按时间与操作人检索。
//
// 设计要点：
//  1. 表结构走 AutoMigrate（op_logs），老库升级只加表不改既有表；
//  2. 只记录动作元数据，detail 在写入前做敏感字段脱敏，绝不下发/落库 token、口令；
//  3. 按 ts/actor/action 建索引，查询接口支持时间范围、操作人、动作、结果与关键词。
package database

import (
	"strings"
	"time"

	"gorm.io/gorm"
)

// OpLog 一条平台操作日志
type OpLog struct {
	ID     uint64 `gorm:"primaryKey;autoIncrement;column:id" json:"id"`
	Ts     int64  `gorm:"column:ts;not null;index" json:"ts"`                         // 操作时间（毫秒）
	Actor  string `gorm:"column:actor;not null;default:'';index" json:"actor"`         // 操作人
	Role   string `gorm:"column:role;not null;default:''" json:"role"`                 // 操作人角色
	Action string `gorm:"column:action;not null;default:'';index" json:"action"`       // 动作标识
	Target string `gorm:"column:target;not null;default:''" json:"target"`             // 操作对象
	Result string `gorm:"column:result;not null;default:'';index" json:"result"`       // 结果：success/failed/forbidden
	Detail string `gorm:"column:detail;not null;default:''" json:"detail"`             // 脱敏后的补充说明
	IP     string `gorm:"column:ip;not null;default:''" json:"ip"`                     // 来源 IP（TCP 对端）
	UA     string `gorm:"column:ua;not null;default:''" json:"ua"`                     // User-Agent
}

// TableName 指定表名
func (OpLog) TableName() string { return "op_logs" }

// OpLogQuery 操作日志查询条件
type OpLogQuery struct {
	From     int64  // 起始时间（毫秒，含）
	To       int64  // 结束时间（毫秒，含）
	Actor    string // 操作人（精确匹配）
	Action   string // 动作（精确匹配）
	Result   string // 结果（精确匹配）
	Keyword  string // 对象/说明关键词
	Page     int
	PageSize int
}

// CreateOpLog 写入一条操作日志
func (s *TaskStore) CreateOpLog(entry *OpLog) error {
	if entry.Ts == 0 {
		entry.Ts = time.Now().UnixMilli()
	}
	return s.db.Create(entry).Error
}

func (q OpLogQuery) apply(db *gorm.DB) *gorm.DB {
	if q.From > 0 {
		db = db.Where("ts >= ?", q.From)
	}
	if q.To > 0 {
		db = db.Where("ts <= ?", q.To)
	}
	if q.Actor != "" {
		db = db.Where("actor = ?", q.Actor)
	}
	if q.Action != "" {
		db = db.Where("action = ?", q.Action)
	}
	if q.Result != "" {
		db = db.Where("result = ?", q.Result)
	}
	if q.Keyword != "" {
		kw := "%" + escapeLike(q.Keyword) + "%"
		db = db.Where("(target LIKE ? ESCAPE '\\' OR detail LIKE ? ESCAPE '\\')", kw, kw)
	}
	return db
}

func escapeLike(s string) string {
	s = strings.ReplaceAll(s, "\\", "\\\\")
	s = strings.ReplaceAll(s, "%", "\\%")
	s = strings.ReplaceAll(s, "_", "\\_")
	return s
}

// QueryOpLogs 按条件分页查询操作日志（时间倒序）
func (s *TaskStore) QueryOpLogs(q OpLogQuery) ([]*OpLog, int64, error) {
	if q.PageSize <= 0 || q.PageSize > 200 {
		q.PageSize = 50
	}
	if q.Page <= 0 {
		q.Page = 1
	}

	var total int64
	if err := q.apply(s.db.Model(&OpLog{})).Count(&total).Error; err != nil {
		return nil, 0, err
	}

	var items []*OpLog
	err := q.apply(s.db.Model(&OpLog{})).
		Order("ts DESC, id DESC").
		Offset((q.Page - 1) * q.PageSize).
		Limit(q.PageSize).
		Find(&items).Error
	return items, total, err
}

// OpLogFacets 返回日志里出现过的操作人与动作，供筛选项使用
func (s *TaskStore) OpLogFacets() (actors []string, actions []string, err error) {
	if err = s.db.Model(&OpLog{}).
		Where("actor <> ''").
		Distinct().
		Order("actor ASC").
		Pluck("actor", &actors).Error; err != nil {
		return nil, nil, err
	}
	if err = s.db.Model(&OpLog{}).
		Where("action <> ''").
		Distinct().
		Order("action ASC").
		Pluck("action", &actions).Error; err != nil {
		return nil, nil, err
	}
	return actors, actions, nil
}
