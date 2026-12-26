package model

import (
	"maps"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/setting/ratio_setting"
	"github.com/glebarez/sqlite"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

func useOptionRatioTestDB(t *testing.T) *gorm.DB {
	t.Helper()
	previousDB := DB
	previousType := common.MainDatabaseType()
	previousGroupRatio := ratio_setting.GroupRatio2JSONString()
	previousGroupGroupRatio := ratio_setting.GroupGroupRatio2JSONString()
	common.OptionMapRWMutex.RLock()
	previousOptionMap := maps.Clone(common.OptionMap)
	common.OptionMapRWMutex.RUnlock()

	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	require.NoError(t, err)
	sqlDB, err := db.DB()
	require.NoError(t, err)
	sqlDB.SetMaxOpenConns(1)
	require.NoError(t, db.AutoMigrate(&Option{}, &SystemTask{}))
	DB = db
	common.SetMainDatabaseType(common.DatabaseTypeSQLite)
	common.OptionMapRWMutex.Lock()
	common.OptionMap = map[string]string{
		groupRatioOptionKey:           previousGroupRatio,
		groupRatioAliasOptionKey:      previousGroupRatio,
		groupGroupRatioOptionKey:      previousGroupGroupRatio,
		groupGroupRatioAliasOptionKey: previousGroupGroupRatio,
	}
	common.OptionMapRWMutex.Unlock()
	t.Cleanup(func() {
		DB = previousDB
		common.SetMainDatabaseType(previousType)
		require.NoError(t, ratio_setting.UpdateGroupRatioByJSONString(previousGroupRatio))
		require.NoError(t, ratio_setting.UpdateGroupGroupRatioByJSONString(previousGroupGroupRatio))
		common.OptionMapRWMutex.Lock()
		common.OptionMap = previousOptionMap
		common.OptionMapRWMutex.Unlock()
		require.NoError(t, sqlDB.Close())
	})
	return db
}

func requireOptionValueForRatio(t *testing.T, db *gorm.DB, key string) string {
	t.Helper()
	var option Option
	require.NoError(t, db.Where(&Option{Key: key}).First(&option).Error)
	return option.Value
}

func requireOptionMapValue(t *testing.T, key string) string {
	t.Helper()
	common.OptionMapRWMutex.RLock()
	defer common.OptionMapRWMutex.RUnlock()
	return common.OptionMap[key]
}

func TestGroupRatioLoadAndUpdateSyncAuthoritativeValue(t *testing.T) {
	updated := `{"default":1,"vip":0.8,"svip":0.6,"补偿分组":0.15,"其他分组":1.25,"免费分组":0}`
	stale := `{"default":1,"vip":0.8,"svip":0.6,"补偿分组":0,"其他分组":1.25,"免费分组":0}`
	expected := map[string]float64{
		"default": 1,
		"vip":     0.8,
		"svip":    0.6,
		"补偿分组":    0.15,
		"其他分组":    1.25,
		"免费分组":    0,
	}

	for _, tc := range []struct {
		name  string
		order []Option
	}{
		{
			name: "alias loaded after primary",
			order: []Option{
				{Key: groupRatioOptionKey, Value: updated},
				{Key: groupRatioAliasOptionKey, Value: stale},
			},
		},
		{
			name: "alias loaded before primary",
			order: []Option{
				{Key: groupRatioAliasOptionKey, Value: stale},
				{Key: groupRatioOptionKey, Value: updated},
			},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			db := useOptionRatioTestDB(t)
			for i := range tc.order {
				require.NoError(t, db.Create(&tc.order[i]).Error)
			}

			require.NoError(t, LoadOptionsFromDatabase())
			assert.Equal(t, expected, ratio_setting.GetGroupRatioCopy())
			assert.Equal(t, updated, requireOptionMapValue(t, groupRatioOptionKey))
			assert.Equal(t, updated, requireOptionMapValue(t, groupRatioAliasOptionKey))

			next := `{"default":1,"vip":0.8,"svip":0.6,"补偿分组":0.1,"其他分组":1.25,"免费分组":0}`
			require.NoError(t, UpdateOption(groupRatioOptionKey, next))
			assert.Equal(t, next, requireOptionValueForRatio(t, db, groupRatioOptionKey))
			assert.Equal(t, next, requireOptionValueForRatio(t, db, groupRatioAliasOptionKey))
			assert.Equal(t, next, requireOptionMapValue(t, groupRatioOptionKey))
			assert.Equal(t, next, requireOptionMapValue(t, groupRatioAliasOptionKey))
			expectedNext := maps.Clone(expected)
			expectedNext["补偿分组"] = 0.1
			assert.Equal(t, expectedNext, ratio_setting.GetGroupRatioCopy())

			for range 2 {
				require.NoError(t, LoadOptionsFromDatabase())
				assert.Equal(t, expectedNext, ratio_setting.GetGroupRatioCopy())
			}

			// A stale legacy write from another instance must not override the
			// authoritative option on reload or full sync.
			require.NoError(t, db.Model(&Option{}).
				Where(&Option{Key: groupRatioAliasOptionKey}).
				Update("value", stale).Error)
			ReloadOptionFromDatabase(groupRatioAliasOptionKey)
			assert.Equal(t, expectedNext, ratio_setting.GetGroupRatioCopy())
			assert.Equal(t, next, requireOptionMapValue(t, groupRatioOptionKey))
			assert.Equal(t, next, requireOptionMapValue(t, groupRatioAliasOptionKey))

			require.NoError(t, LoadOptionsFromDatabase())
			assert.Equal(t, expectedNext, ratio_setting.GetGroupRatioCopy())
		})
	}
}

func TestGroupRatioSaveWithoutLegacyAliasStaysConsistent(t *testing.T) {
	db := useOptionRatioTestDB(t)
	updated := `{"default":1,"vip":0.8,"补偿分组":0.15,"其他分组":1.25,"免费分组":0}`

	require.NoError(t, UpdateOption(groupRatioOptionKey, updated))
	assert.Equal(t, updated, requireOptionValueForRatio(t, db, groupRatioOptionKey))
	var alias Option
	assert.ErrorIs(t, db.Where(&Option{Key: groupRatioAliasOptionKey}).First(&alias).Error, gorm.ErrRecordNotFound)
	assert.Equal(t, updated, requireOptionMapValue(t, groupRatioOptionKey))
	assert.Equal(t, updated, requireOptionMapValue(t, groupRatioAliasOptionKey))
	assert.Equal(t, map[string]float64{
		"default": 1,
		"vip":     0.8,
		"补偿分组":    0.15,
		"其他分组":    1.25,
		"免费分组":    0,
	}, ratio_setting.GetGroupRatioCopy())

	for range 2 {
		require.NoError(t, LoadOptionsFromDatabase())
		assert.Equal(t, 0.15, ratio_setting.GetGroupRatio("补偿分组"))
		assert.Equal(t, updated, requireOptionMapValue(t, groupRatioOptionKey))
		assert.Equal(t, updated, requireOptionMapValue(t, groupRatioAliasOptionKey))
	}
	assert.ErrorIs(t, db.Where(&Option{Key: groupRatioAliasOptionKey}).First(&alias).Error, gorm.ErrRecordNotFound)
}

func TestGroupRatioAliasUpdateWritesAuthoritativeValue(t *testing.T) {
	db := useOptionRatioTestDB(t)
	value := `{"default":1,"vip":0.8,"补偿分组":0.2}`

	require.NoError(t, UpdateOption(groupRatioAliasOptionKey, value))
	assert.Equal(t, value, requireOptionValueForRatio(t, db, groupRatioOptionKey))
	assert.Equal(t, value, requireOptionValueForRatio(t, db, groupRatioAliasOptionKey))
	assert.Equal(t, value, requireOptionMapValue(t, groupRatioOptionKey))
	assert.Equal(t, value, requireOptionMapValue(t, groupRatioAliasOptionKey))
	assert.Equal(t, 0.2, ratio_setting.GetGroupRatio("补偿分组"))
}

func TestGroupRatioRejectsInvalidValuesWithoutChangingState(t *testing.T) {
	db := useOptionRatioTestDB(t)
	initial := `{"default":1,"补偿分组":0.15}`
	require.NoError(t, UpdateOption(groupRatioOptionKey, initial))

	for _, invalid := range []string{"", "null", `{"补偿分组":-0.1}`, `{"补偿分组":"bad"}`} {
		t.Run(invalid, func(t *testing.T) {
			require.Error(t, UpdateOption(groupRatioOptionKey, invalid))
			assert.Equal(t, initial, requireOptionValueForRatio(t, db, groupRatioOptionKey))
			assert.Equal(t, 0.15, ratio_setting.GetGroupRatio("补偿分组"))
			assert.Equal(t, initial, requireOptionMapValue(t, groupRatioOptionKey))
		})
	}

	conflict := map[string]string{
		groupRatioOptionKey:      `{"default":1,"补偿分组":0.2}`,
		groupRatioAliasOptionKey: `{"default":1,"补偿分组":0.3}`,
	}
	require.Error(t, UpdateOptionsBulk(conflict))
	assert.Equal(t, initial, requireOptionValueForRatio(t, db, groupRatioOptionKey))
	assert.Equal(t, 0.15, ratio_setting.GetGroupRatio("补偿分组"))
}

func TestGroupGroupRatioLoadAndUpdateSyncAuthoritativeValue(t *testing.T) {
	db := useOptionRatioTestDB(t)
	primary := `{"vip":{"vip":0.9},"svip":{"vip":0.8}}`
	alias := `{"vip":{"vip":0},"svip":{"vip":0.8}}`
	require.NoError(t, db.Create(&Option{Key: groupGroupRatioOptionKey, Value: primary}).Error)
	require.NoError(t, db.Create(&Option{Key: groupGroupRatioAliasOptionKey, Value: alias}).Error)

	require.NoError(t, LoadOptionsFromDatabase())
	ratio, ok := ratio_setting.GetGroupGroupRatio("vip", "vip")
	require.True(t, ok)
	assert.Equal(t, 0.9, ratio)

	next := `{"vip":{"vip":0.7},"svip":{"vip":0.8}}`
	require.NoError(t, UpdateOption(groupGroupRatioOptionKey, next))
	assert.Equal(t, next, requireOptionValueForRatio(t, db, groupGroupRatioOptionKey))
	assert.Equal(t, next, requireOptionValueForRatio(t, db, groupGroupRatioAliasOptionKey))
	assert.Equal(t, next, requireOptionMapValue(t, groupGroupRatioOptionKey))
	assert.Equal(t, next, requireOptionMapValue(t, groupGroupRatioAliasOptionKey))

	require.NoError(t, LoadOptionsFromDatabase())
	ratio, ok = ratio_setting.GetGroupGroupRatio("vip", "vip")
	require.True(t, ok)
	assert.Equal(t, 0.7, ratio)
}
