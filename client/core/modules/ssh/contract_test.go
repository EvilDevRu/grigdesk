package ssh

import (
	"bytes"
	"testing"
)

// Несогласованный статус или отпечаток другого сервера никогда не должен
// разблокировать вход. Невалидная операция не инициирует сетевую активность.
func TestHostKeyBoundary(t *testing.T) {
	ex := newExample()
	p := ex.Profiles[4]
	check := ex.probe(p)
	if !check.valid(p) || check.Status != "changed" {
		t.Fatal(check)
	}
	for _, change := range []func(*Check){
		func(c *Check) {
			c.Status = "trusted"
		},
		func(c *Check) {
			c.Decision = "trust_required"
		},
		func(c *Check) {
			c.Current.Host = "other"
		},
		func(c *Check) {
			c.Current.Port = 222
		},
		func(c *Check) {
			c.Current.Algorithm = ""
		},
		func(c *Check) {
			c.Current.Fingerprint = "\x1b[2J"
		},
		func(c *Check) {
			c.Previous = &c.Current
		},
		func(c *Check) {
			c.Previous = nil
		},
		func(c *Check) {
			c.Challenge = "../other"
		},
	} {
		modified := check
		change(&modified)
		if modified.valid(p) {
			t.Fatal("Принята подмена", modified)
		}
	}
	for _, kind := range []string{"trust", "open", "grant", "input", "exec"} {
		q := Query{Kind: kind, Profile: p, Check: check}
		if result := Handle(t.Context(), 0, q); result.Error != "invalid" {
			t.Fatal(kind, result)
		}
	}
	secret := []byte{1, 2, 3}
	q := Query{Kind: "open", Profile: p, Check: check}
	result := Open(t.Context(), 0, q, secret)
	if result.Error != "invalid" || !bytes.Equal(secret, make([]byte, 3)) {
		t.Fatal("Пароль принят до решения или не очищен")
	}

	for _, id := range []string{"", "../safe", "a?b", "s#1", "s%2fother", "x/y"} {
		if NewChannel(0, id) != nil {
			t.Fatal("Некорректный идентификатор", id)
		}

		for _, kind := range []string{"close", "grant", "revoke"} {
			if (Query{Kind: kind, ID: id}).valid() {
				t.Fatal("Операция приняла некорректный идентификатор", kind, id)
			}
		}
	}
}

// Два входа в один профиль не делят допуск. Смена доступа в деморежиме
// должна оставлять неизменными уже выданные снимки и соседние терминалы.
func TestSampleAccess(t *testing.T) {
	ex := newExample()
	ex.open(ex.Profiles[0])
	before := ex.handle(Query{Kind: "list"}).Directory.Sessions[0]
	grant := ex.handle(Query{Kind: "grant", ID: before.ID})

	if grant.Session == nil || !*grant.Session.Allowed || grant.Session.Generation != before.Generation+1 {
		t.Fatal(grant)
	}

	for _, current := range ex.Sessions {
		if *current.Allowed != (current.ID == before.ID) {
			t.Fatal("Допуск должен измениться только у выбранной сессии")
		}
	}

	revoke := ex.handle(Query{Kind: "revoke", ID: before.ID})

	if revoke.Session == nil || *revoke.Session.Allowed || *ex.Sessions[0].Allowed {
		t.Fatal(revoke)
	}

	if *before.Allowed || !*grant.Session.Allowed {
		t.Fatal("Смена доступа изменила предыдущие снимки")
	}

	ex.handle(Query{Kind: "close", ID: before.ID})

	if reply := ex.handle(Query{Kind: "grant", ID: before.ID}); reply.Error != "expired" {
		t.Fatal("Закрытая сессия получила допуск", reply)
	}
}

// Оба переключателя относятся к одной сессии даже при двух входах
// на тот же сервер. Старый снимок не позволяет вернуть отозванный доступ.
func TestSampleApproval(t *testing.T) {
	ex := newExample()
	other := ex.open(ex.Profiles[0]).Session
	s := ex.Sessions[0]
	q := Query{Kind: "approval", ID: s.ID, Generation: s.Generation, AutoApprove: new(true)}
	if ex.handle(q).Error != "expired" {
		t.Fatal("Смена режима открыла доступ")
	}
	grant := ex.handle(Query{Kind: "grant", ID: s.ID}).Session
	q.Generation = grant.Generation
	auto := ex.handle(q).Session
	if auto == nil || !*auto.AutoApprove || *grant.AutoApprove || *other.AutoApprove {
		t.Fatal("Изменение не изолировано")
	}
	q.Generation = auto.Generation
	if again := ex.handle(q).Session; again == nil || again.Generation != auto.Generation {
		t.Fatal("Повтор того же решения изменил поколение")
	}
	ex.handle(Query{Kind: "revoke", ID: s.ID})
	grant = ex.handle(Query{Kind: "grant", ID: s.ID}).Session
	if *grant.AutoApprove || ex.handle(q).Error != "expired" {
		t.Fatal("Повторная выдача доступа восстановила автоматический режим")
	}
}

// Старый сервер позволяет выдавать обычный доступ. Отключение подтверждений
// не должно пройти без явного выбора, идентификатора или поколения.
func TestApprovalContract(t *testing.T) {
	s := newExample().Sessions[0]
	s.AutoApprove = nil
	if !s.valid() {
		t.Fatal("Потеряна совместимость с прежним сервером")
	}
	s.AutoApprove = new(true)
	if s.valid() {
		t.Fatal("Принят автоматический режим без доступа")
	}
	for _, q := range []Query{
		{Kind: "approval", ID: s.ID, Generation: 1},
		{Kind: "approval", ID: s.ID, AutoApprove: new(true)},
		{Kind: "approval", ID: "../other", Generation: 1, AutoApprove: new(true)},
	} {
		if q.valid() {
			t.Fatal(q)
		}
	}
}

// Дублирующиеся идентификаторы и неполные записи недопустимы. Нельзя
// трактовать отсутствие флага агента как запрет, отсутствующий список как пустой.
func TestDirectory(t *testing.T) {
	ex := newExample()
	if !ex.Directory.valid() {
		t.Fatal("Некорректный демонабор")
	}
	s := ex.Sessions[0]
	s.Allowed = nil
	for _, d := range []Directory{
		{Profiles: ex.Profiles},
		{Sessions: ex.Sessions},
		{Profiles: ex.Profiles, Sessions: []Session{s}},
		{Profiles: append(ex.Profiles, ex.Profiles[0]), Sessions: ex.Sessions},
		{Profiles: ex.Profiles, Sessions: append(ex.Sessions, ex.Sessions[0])},
	} {
		if d.valid() {
			t.Fatal("Принят неполный или неоднозначный список")
		}
	}
}
