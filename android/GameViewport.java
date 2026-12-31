package io.github.cy642.nordrun;

import android.app.Activity;
import android.graphics.Insets;
import android.os.Build;
import android.view.WindowInsets;
import android.webkit.WebView;
import android.widget.FrameLayout;

/** Fit the live game inside the usable window, including the system caption on desktop. */
final class GameViewport extends FrameLayout {
    private final Activity activity;

    GameViewport(Activity activity, WebView game) {
        super(activity);
        this.activity = activity;
        setBackgroundColor(0xff081118);
        // WebView treats WRAP_CONTENT as an unbounded document and can report 0vh.
        addView(game, LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT);
    }

    @Override public WindowInsets onApplyWindowInsets(WindowInsets insets) {
        if (!activity.isInMultiWindowMode()) {
            setPadding(0, 0, 0, 0);
            return insets;
        }
        if (Build.VERSION.SDK_INT >= 30) {
            Insets bars = insets.getInsets(WindowInsets.Type.systemBars()
                    | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
            setPadding(bars.left, bars.top, bars.right, bars.bottom);
            return WindowInsets.CONSUMED;
        }
        setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
        return insets.consumeSystemWindowInsets();
    }
}
