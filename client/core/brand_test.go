package main

import (
	"bytes"
	"cmp"
	"encoding/xml"
	"image"
	"image/png"
	"os"
	"testing"
)

// SVG приложения, знак в интерфейсе, оба варианта для сайта и Android VectorDrawable
// должны сохранять контур одного мастера вместе с просветом между крыльями.
func TestViewBrand(t *testing.T) {
	const wing = "#BBAAFF"
	var outline string

	for index, file := range []struct {
		name string
		fill string
	}{
		{"../brand/icon.svg", wing},
		{"../brand/swift.svg", wing},
		{"../brand/swift-ink.svg", "#12131A"},
		{"../android/res/drawable/ic_swift.xml", wing},
	} {
		data, err := os.ReadFile(file.name)
		if err != nil {
			t.Fatal(err)
		}

		var icon struct {
			Paths []struct {
				D         string `xml:"d,attr"`
				Fill      string `xml:"fill,attr"`
				PathData  string `xml:"pathData,attr"`
				FillColor string `xml:"fillColor,attr"`
			} `xml:"path"`
		}
		if err := xml.Unmarshal(data, &icon); err != nil {
			t.Fatal(err)
		}
		if len(icon.Paths) != 1 {
			t.Fatalf("%s: нужен один контур", file.name)
		}

		path := icon.Paths[0]
		if index == 0 {
			outline = path.D
		}
		if outline == "" || cmp.Or(path.D, path.PathData) != outline {
			t.Errorf("%s: контур отличается от мастера", file.name)
		}
		if got := cmp.Or(path.Fill, path.FillColor); got != file.fill {
			t.Errorf("%s: цвет %q вместо %q", file.name, got, file.fill)
		}
	}

	mark, err := os.ReadFile("../ui/components/GrigDeskMark.qml")
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Contains(mark, []byte(`"`+outline+`"`)) {
		t.Error("контур знака в окне отличается от мастера")
	}
}

// Система двигает слои под маской рабочего стола независимо друг от друга.
// Даже у краёв холста 108 dp фон должен оставаться непрозрачным, а знак — отдельным.
func TestViewLauncher(t *testing.T) {
	const root = "../android/res/"
	data, err := os.ReadFile(root + "mipmap-anydpi-v26/ic_launcher.xml")
	if err != nil {
		t.Fatal(err)
	}

	var icon struct {
		XMLName    xml.Name `xml:"adaptive-icon"`
		Background struct {
			Drawable string `xml:"drawable,attr"`
		} `xml:"background"`
		Foreground struct {
			Drawable string `xml:"drawable,attr"`
			Inset    string `xml:"inset,attr"`
		} `xml:"foreground>inset"`
	}
	if err := xml.Unmarshal(data, &icon); err != nil {
		t.Fatal(err)
	}
	if icon.Background.Drawable != "@drawable/ic_sky" || icon.Foreground.Drawable != "@drawable/ic_swift" {
		t.Fatal("у значка должны быть отдельные слои фона и знака")
	}
	if icon.Foreground.Inset != "24%" {
		t.Errorf("отступ знака %q вместо 24%%", icon.Foreground.Inset)
	}

	file, err := os.Open(root + "drawable-nodpi/ic_sky.png")
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	sky, err := png.Decode(file)
	if err != nil {
		t.Fatal(err)
	}
	background, ok := sky.(interface{ Opaque() bool })
	if sky.Bounds().Size() != image.Pt(432, 432) || !ok || !background.Opaque() {
		t.Fatal("нужен непрозрачный фон 432 × 432")
	}
	if sky.At(216, 216) == sky.At(270, 313) {
		t.Error("пропала светлая дуга на фоне значка")
	}
}
