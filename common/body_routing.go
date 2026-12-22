package common

import (
	"bytes"
	"errors"
	"io"
	"sync/atomic"

	"github.com/MoeForge/moego/ojson"
)

type routingFields map[string]ojson.Result

func bodyRoutingCache(storage BodyStorage) *atomic.Pointer[routingFields] {
	switch body := storage.(type) {
	case *memoryStorage:
		if atomic.LoadInt32(&body.closed) == 0 {
			return &body.routing
		}
	case *diskStorage:
		if atomic.LoadInt32(&body.closed) == 0 {
			return &body.routing
		}
	}
	return nil
}

func (fields routingFields) lookup(paths []string) ([]ojson.Result, bool) {
	values := make([]ojson.Result, len(paths))
	for index, path := range paths {
		value, known := fields[path]
		if !known {
			return nil, false
		}
		values[index] = value
	}
	return values, true
}

type routingScanner struct {
	fields                  routingFields
	depth                   int
	offset                  int
	object, quoted, escaped bool
	readingKey              bool
	key                     string
	modelCount              int
	fragment                []byte
	overflow                bool
}

func (scan *routingScanner) collect(part []byte) {
	if scan.overflow || !scan.readingKey && scan.key == "" {
		return
	}
	if len(scan.fragment) == 0 {
		part = bytes.TrimLeft(part, " \t\n\r")
	}
	if scan.readingKey && !scan.quoted {
		part = bytes.TrimRight(part, " \t\n\r")
	}
	if len(scan.fragment)+len(part) > 4096 {
		scan.overflow = true
		return
	}
	scan.fragment = append(scan.fragment, part...)
}

func (scan *routingScanner) delimiter(mark byte, part []byte, index int) {
	scan.collect(part)
	raw := bytes.TrimSpace(scan.fragment)
	if mark == ':' {
		scan.key = ""
		if !scan.overflow && len(raw) >= 2 && raw[0] == '"' && raw[len(raw)-1] == '"' {
			key := ojson.ParseBytes(raw).String()
			if key == "model" {
				scan.modelCount++
			}
			if value, known := scan.fields[key]; known && !value.Exists() {
				scan.key = key
			}
		}
	} else if scan.key != "" {
		if scan.overflow {
			delete(scan.fields, scan.key)
		} else {
			value := ojson.ParseBytes(raw)
			value.Index = scan.offset + index - len(scan.fragment)
			scan.fields[scan.key] = value
		}
		scan.key = ""
	}
	scan.readingKey = mark == ','
	scan.fragment = scan.fragment[:0]
	scan.overflow = false
}

func (scan *routingScanner) Write(data []byte) (int, error) {
	start := 0
	for index := 0; index < len(data); index++ {
		if scan.quoted {
			end := bytes.IndexByte(data[index:], '"')
			if end < 0 {
				end = len(data) - index
			}
			last := index + end - 1
			for last >= index && data[last] == '\\' {
				last--
			}
			escaped := (index+end-1-last)%2 != 0
			if last < index && scan.escaped {
				escaped = !escaped
			}
			index += end
			scan.escaped = index == len(data) && escaped
			scan.quoted = index == len(data) || escaped
			continue
		}
		mark := data[index]
		switch mark {
		case '"':
			scan.quoted = true
		case '{', '[':
			scan.depth++
			if scan.depth == 1 && mark == '{' {
				scan.object, scan.readingKey = true, true
				start = index + 1
			}
		case '}', ']', ',', ':':
			if scan.depth == 1 && scan.object {
				scan.delimiter(mark, data[start:index], index)
				start = index + 1
			}
			if mark == '}' || mark == ']' {
				scan.depth--
			}
		}
	}
	if scan.depth > 0 && scan.object {
		scan.collect(data[start:])
	}
	scan.offset += len(data)
	return len(data), nil
}

func ReadRoutingJSON(storage BodyStorage) ([]ojson.Result, error) {
	cache := bodyRoutingCache(storage)
	if cache != nil && cache.Load() != nil {
		return ReadBodyJSONFields(storage, "model", "group")
	}
	scan := routingScanner{fields: routingFields{
		"model": {}, "group": {}, "stream": {}, "background": {}, "prompt_cache_key": {},
	}}
	var valid bool
	if !storage.IsDisk() && storage.Size() <= 64<<10 {
		data, err := storage.Bytes()
		if err != nil {
			return nil, err
		}
		valid = ojson.ValidBytes(data)
		if valid {
			_, _ = scan.Write(data)
		}
	} else {
		reader, err := storage.NewReader()
		if err != nil {
			return nil, err
		}
		defer reader.Close()
		valid, err = ojson.ValidReader(io.TeeReader(reader, &scan))
		if err != nil {
			return nil, err
		}
	}
	if !valid {
		return nil, errors.New("invalid JSON request body")
	}
	if scan.modelCount > 1 {
		return nil, errors.New("model must be provided once")
	}
	if cache != nil {
		fields := scan.fields
		cache.Store(&fields)
	}
	if values, ok := scan.fields.lookup([]string{"model", "group"}); ok {
		return values, nil
	}
	return ReadBodyJSONFields(storage, "model", "group")
}
