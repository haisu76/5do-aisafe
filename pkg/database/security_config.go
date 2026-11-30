package database

import (
	"time"

	"gorm.io/gorm"
)

// AppSetting 平台级键值配置（安全设置等），按 key 覆盖写入。
type AppSetting struct {
	Key       string `gorm:"primaryKey;size:128"`
	Value     string `gorm:"type:text"`
	UpdatedAt int64
}

func (s *TaskStore) ensureAppSettings() error {
	return s.db.AutoMigrate(&AppSetting{})
}

// GetAppSetting 读取配置；不存在时返回空串。
func (s *TaskStore) GetAppSetting(key string) (string, error) {
	if err := s.ensureAppSettings(); err != nil {
		return "", err
	}
	var row AppSetting
	err := s.db.First(&row, "key = ?", key).Error
	if err == gorm.ErrRecordNotFound {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	return row.Value, nil
}

// SetAppSetting 覆盖写入配置。
func (s *TaskStore) SetAppSetting(key, value string) error {
	if err := s.ensureAppSettings(); err != nil {
		return err
	}
	return s.db.Save(&AppSetting{Key: key, Value: value, UpdatedAt: time.Now().UnixMilli()}).Error
}
